// =====================================================================
// Data layer — talks to Supabase directly (no backend server).
//
// Keeps the exact same interface the screens used with the old axios
// client: every call resolves to `{ data: { success, message, data } }`
// and failures throw an error shaped like an axios error
// (`error.response.data.message`) so utils/errorHandler.js keeps working.
//
// Business rules (capacity, unique room numbers, payment validation,
// per-user isolation) are enforced in Postgres — see
// supabase/migrations/*_init.sql.
// =====================================================================
import { supabase } from '../lib/supabase';

const SHARING_TYPES = { 1: 'Single', 2: 'Double', 3: 'Triple', 4: 'Four', 5: 'Five', 6: 'Six' };
const sharingTypeName = (n) => SHARING_TYPES[n] || 'Unknown';

// ---------- response helpers ----------

const ok = (data, message) => ({ status: 200, data: { success: true, message, data } });

const fail = (message, status = 400) => {
    const err = new Error(message);
    err.response = { status, data: { success: false, message } };
    return err;
};

// Turns a Supabase/Postgres error into a friendly message.
const toApiError = (error, notFoundMessage) => {
    if (!error) return fail('Something went wrong. Please try again.');
    if (error.response) return error; // already an API error

    const { code, message = '' } = error;
    if (code === 'PGRST116') return fail(notFoundMessage || 'Resource not found', 404); // .single() found no row
    if (code === '23505') return fail('Room number already exists');                   // unique violation
    if (code === '23514') {                                                              // check violation
        if (message.includes('phone_number')) return fail('Phone number must be 10 digits');
        if (message.includes('sharing_type')) return fail('Sharing type must be between 1 and 6');
        if (message.includes('total_beds')) return fail('Total beds must be between 1 and 10');
        if (message.includes('advance_amount')) return fail('Advance amount must be 0 or greater');
        if (message.includes('due_amount')) return fail('Due amount must be 0 or greater');
        return fail('Invalid data');
    }
    if (code === '23503') return fail('Cannot delete: other records still reference this item');
    if (code === '42501') return fail('Unauthorized. Please login again.', 401);
    if (message.includes('Network request failed') || message.includes('Failed to fetch')) {
        return fail('Network error. Please check your internet connection.', 0);
    }
    return fail(message || 'Something went wrong. Please try again.');
};

// Runs a handler and converts any thrown Supabase error into the API error shape.
const handle = async (fn, notFoundMessage) => {
    try {
        return await fn();
    } catch (error) {
        throw toApiError(error, notFoundMessage);
    }
};

const unwrap = ({ data, error }) => {
    if (error) throw error;
    return data;
};

const isBlank = (v) => v === undefined || v === null || (typeof v === 'string' && v.trim() === '');
const has = (v) => v !== undefined && v !== null && v !== '';
const toInt = (v) => (has(v) ? parseInt(v, 10) : undefined);
const inRange = (v, min, max) => Number.isInteger(v) && v >= min && v <= max;

// ---------- DTO mapping (same shape as the old .NET TenantDto / RoomDto) ----------

const toTenantDto = (t) => ({
    id: t.id,
    name: t.name,
    phoneNumber: t.phone_number,
    sharingType: t.sharing_type ? sharingTypeName(t.sharing_type) : '',
    roomId: t.room_id,
    roomNumber: t.room_number ?? 0,
    rentAmount: t.rent_amount ?? 0,
    advanceAmount: t.advance_amount,
    joinDate: t.join_date,
    lastPaidDate: t.last_paid_date,
    isActive: t.is_active,
    daysSinceLastPayment: t.days_since_last_payment,
    isOverdue: t.is_overdue,
    dueAmount: t.due_amount,
    currentDue: t.current_due,
    monthsElapsed: t.months_elapsed,
    createdAt: t.created_at,
});

const toRoomDto = (r, tenants = []) => ({
    id: r.id,
    roomNumber: r.room_number,
    sharingType: sharingTypeName(r.sharing_type),
    totalBeds: r.total_beds,
    occupiedBeds: r.occupied_beds,
    availableBeds: r.available_beds,
    isAvailable: r.is_available,
    activeTenants: r.active_tenants,
    rentPerBed: r.rent_per_bed,
    floor: r.floor,
    createdAt: r.created_at,
    tenants,
});

// Loads active tenants for the given rooms, grouped by room id.
const activeTenantsByRoom = async (roomIds) => {
    if (!roomIds.length) return {};
    const rows = unwrap(
        await supabase.from('tenant_details').select('*').in('room_id', roomIds).eq('is_active', true)
    );
    return rows.reduce((acc, t) => {
        (acc[t.room_id] = acc[t.room_id] || []).push(toTenantDto(t));
        return acc;
    }, {});
};

const fetchTenantDto = async (id) =>
    toTenantDto(unwrap(await supabase.from('tenant_details').select('*').eq('id', id).single()));

const fetchRoomDto = async (id) => {
    const room = unwrap(await supabase.from('room_details').select('*').eq('id', id).single());
    const byRoom = await activeTenantsByRoom([room.id]);
    return toRoomDto(room, byRoom[room.id] || []);
};

// =====================================================================
// Tenants
// =====================================================================

export const tenantApi = {
    // Sorted: active first, then highest stored due amount (same as .NET)
    getAll: (searchTerm, sharingType, isActive) =>
        handle(async () => {
            let query = supabase.from('tenant_details').select('*');
            if (sharingType) query = query.eq('sharing_type', sharingType);
            if (isActive !== undefined && isActive !== null) query = query.eq('is_active', isActive);
            query = query.order('is_active', { ascending: false }).order('due_amount', { ascending: false });

            let rows = unwrap(await query);
            if (!isBlank(searchTerm)) {
                const term = searchTerm.trim().toLowerCase();
                rows = rows.filter(
                    (t) => t.name.toLowerCase().includes(term) || (t.phone_number || '').includes(term)
                );
            }
            return ok(rows.map(toTenantDto), 'Tenants retrieved successfully');
        }),

    getById: (id) =>
        handle(async () => ok(await fetchTenantDto(id), 'Tenant retrieved successfully'), 'Tenant not found'),

    // Active tenants that are overdue, most days since payment first
    getOverdue: () =>
        handle(async () => {
            const rows = unwrap(
                await supabase
                    .from('tenant_details')
                    .select('*')
                    .eq('is_active', true)
                    .eq('is_overdue', true)
                    .order('days_since_last_payment', { ascending: false })
            );
            return ok(rows.map(toTenantDto), 'Overdue tenants retrieved successfully');
        }),

    create: (data) =>
        handle(async () => {
            const advanceAmount = toInt(data.advanceAmount) ?? 0;
            const dueAmount = toInt(data.dueAmount) ?? 0;

            if (isBlank(data.name)) throw fail('Name is required');
            if (data.name.length > 100) throw fail('Name must be at most 100 characters');
            if (isBlank(data.phoneNumber)) throw fail('Phone number is required');
            if (!/^\d{10}$/.test(data.phoneNumber)) throw fail('Phone number must be 10 digits');
            if (!data.roomId) throw fail('Room ID is required');
            if (!inRange(advanceAmount, 0, 1000000)) throw fail('Advance amount must be 0 or greater');
            if (isBlank(data.joinDate)) throw fail('Join date is required');
            if (!inRange(dueAmount, 0, 1000000)) throw fail('Due amount must be 0 or greater');

            const inserted = unwrap(
                await supabase
                    .from('tenants')
                    .insert({
                        name: data.name,
                        phone_number: data.phoneNumber,
                        room_id: data.roomId,
                        advance_amount: advanceAmount,
                        join_date: data.joinDate,
                        last_paid_date: data.lastPaidDate || null,
                        is_active: data.isActive !== false,
                        due_amount: dueAmount,
                    })
                    .select('id')
                    .single()
            );
            return ok(await fetchTenantDto(inserted.id), 'Tenant created successfully');
        }),

    update: (id, data) =>
        handle(async () => {
            const current = unwrap(
                await supabase.from('tenants').select('id, room_id, last_paid_date').eq('id', id).single()
            );

            const changes = {};
            if (!isBlank(data.name)) {
                if (data.name.length > 100) throw fail('Name must be at most 100 characters');
                changes.name = data.name;
            }
            if (!isBlank(data.phoneNumber)) {
                if (!/^\d{10}$/.test(data.phoneNumber)) throw fail('Phone number must be 10 digits');
                changes.phone_number = data.phoneNumber;
            }
            if (has(data.advanceAmount)) {
                const advance = toInt(data.advanceAmount);
                if (!inRange(advance, 0, 1000000)) throw fail('Advance amount must be 0 or greater');
                changes.advance_amount = advance;
            }
            if (!isBlank(data.joinDate)) changes.join_date = data.joinDate;

            // A new last-paid date clears the stored residual (same as .NET)
            if (!isBlank(data.lastPaidDate)) {
                const prev = current.last_paid_date ? new Date(current.last_paid_date).getTime() : null;
                if (prev !== new Date(data.lastPaidDate).getTime()) changes.due_amount = 0;
                changes.last_paid_date = data.lastPaidDate;
            }
            if (has(data.dueAmount)) {
                const due = toInt(data.dueAmount);
                if (!inRange(due, 0, 1000000)) throw fail('Due amount must be 0 or greater');
                changes.due_amount = due;
            }
            if (data.roomId && data.roomId !== current.room_id) changes.room_id = data.roomId;
            if (data.isActive !== undefined && data.isActive !== null) changes.is_active = data.isActive;

            if (Object.keys(changes).length) {
                unwrap(await supabase.from('tenants').update(changes).eq('id', id).select('id').single());
            }
            return ok(await fetchTenantDto(id), 'Tenant updated successfully');
        }, 'Tenant not found'),

    // data: { paidAmount, paymentDate }
    updatePayment: (id, data) =>
        handle(async () => {
            const paidAmount = toInt(data?.paidAmount);
            if (!data?.paymentDate) throw fail('Payment date is required');
            if (!Number.isInteger(paidAmount) || paidAmount <= 0) throw fail('Paid amount must be greater than 0');

            unwrap(
                await supabase.rpc('update_tenant_payment', {
                    p_tenant_id: id,
                    p_paid_amount: paidAmount,
                    p_payment_date: data.paymentDate,
                })
            );
            return ok(await fetchTenantDto(id), 'Payment updated successfully');
        }, 'Tenant not found'),

    delete: (id) =>
        handle(async () => {
            const rows = unwrap(await supabase.from('tenants').delete().eq('id', id).select('id'));
            if (!rows.length) throw fail('Tenant not found', 404);
            return ok(undefined, 'Tenant deleted successfully');
        }),
};

// =====================================================================
// Rooms
// =====================================================================

const buildRoomRow = (data, isCreate) => {
    const f = {
        roomNumber: toInt(data.roomNumber),
        sharingType: toInt(data.sharingType),
        totalBeds: toInt(data.totalBeds),
        rentPerBed: toInt(data.rentPerBed),
        floor: toInt(data.floor),
    };

    if (isCreate && f.roomNumber === undefined) throw fail('Room number is required');
    if (isCreate && f.sharingType === undefined) throw fail('Sharing type is required');
    if (isCreate && f.totalBeds === undefined) throw fail('Total beds is required');
    if (f.roomNumber !== undefined && !Number.isInteger(f.roomNumber)) throw fail('Room number must be a number');
    if (f.sharingType !== undefined && !inRange(f.sharingType, 1, 6)) throw fail('Sharing type must be between 1 and 6');
    if (f.totalBeds !== undefined && !inRange(f.totalBeds, 1, 10)) throw fail('Total beds must be between 1 and 10');

    const row = {};
    if (f.roomNumber !== undefined) row.room_number = f.roomNumber;
    if (f.sharingType !== undefined) row.sharing_type = f.sharingType;
    if (f.totalBeds !== undefined) row.total_beds = f.totalBeds;
    if (Number.isInteger(f.rentPerBed)) row.rent_per_bed = f.rentPerBed;
    if (Number.isInteger(f.floor)) row.floor = f.floor;
    return row;
};

export const roomApi = {
    // Sorted by room number; each room includes its active tenants
    getAll: (searchTerm, sharingType) =>
        handle(async () => {
            let query = supabase.from('room_details').select('*');
            if (!isBlank(searchTerm) && /^-?\d+$/.test(String(searchTerm).trim())) {
                query = query.eq('room_number', parseInt(searchTerm, 10));
            }
            if (sharingType) query = query.eq('sharing_type', sharingType);
            const rooms = unwrap(await query.order('room_number', { ascending: true }));

            const byRoom = await activeTenantsByRoom(rooms.map((r) => r.id));
            return ok(rooms.map((r) => toRoomDto(r, byRoom[r.id] || [])), 'Rooms retrieved successfully');
        }),

    getById: (id) =>
        handle(async () => ok(await fetchRoomDto(id), 'Room retrieved successfully'), 'Room not found'),

    // Rooms of a sharing type that still have a free bed
    getAvailable: (sharingType) =>
        handle(async () => {
            const rooms = unwrap(
                await supabase
                    .from('room_details')
                    .select('*')
                    .eq('sharing_type', sharingType)
                    .eq('is_available', true)
                    .order('room_number', { ascending: true })
            );
            return ok(rooms.map((r) => toRoomDto(r)), 'Available rooms retrieved successfully');
        }),

    create: (data) =>
        handle(async () => {
            const row = buildRoomRow(data, true);
            const inserted = unwrap(await supabase.from('rooms').insert(row).select('id').single());
            return ok(await fetchRoomDto(inserted.id), 'Room created successfully');
        }),

    update: (id, data) =>
        handle(async () => {
            const row = buildRoomRow(data, false);
            if (Object.keys(row).length) {
                unwrap(await supabase.from('rooms').update(row).eq('id', id).select('id').single());
            }
            return ok(await fetchRoomDto(id), 'Room updated successfully');
        }, 'Room not found'),

    delete: (id) =>
        handle(async () => {
            const rows = unwrap(await supabase.from('rooms').delete().eq('id', id).select('id'));
            if (!rows.length) throw fail('Room not found', 404);
            return ok(undefined, 'Room deleted successfully');
        }),
};
