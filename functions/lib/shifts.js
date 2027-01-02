"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.getCairoTimeContext = getCairoTimeContext;
exports.evaluateScheduleDocAtTime = evaluateScheduleDocAtTime;
exports.getScheduleShiftKeyAtTime = getScheduleShiftKeyAtTime;
exports.getCaptainShiftKeyAtTime = getCaptainShiftKeyAtTime;
exports.isScheduleWithinReadyWindow = isScheduleWithinReadyWindow;
exports.isCaptainWithinReadyWindow = isCaptainWithinReadyWindow;
exports.isCaptainInActiveShift = isCaptainInActiveShift;
const CAIRO_TIME_ZONE = "Africa/Cairo";
const WEEKDAY_MAP = {
    sat: "saturday",
    sun: "sunday",
    mon: "monday",
    tue: "tuesday",
    wed: "wednesday",
    thu: "thursday",
    fri: "friday",
};
const WEEKDAY_ORDER = [
    "sunday",
    "monday",
    "tuesday",
    "wednesday",
    "thursday",
    "friday",
    "saturday",
];
/**
 * Computes current Cairo date key, weekday key, and minutes since midnight.
 * @param {number} nowMs Epoch milliseconds.
 * @return {CairoTimeContext} Cairo time context.
 */
function getCairoTimeContext(nowMs) {
    var _a, _b, _c, _d, _e, _f, _g;
    const formatter = new Intl.DateTimeFormat("en-US", {
        timeZone: CAIRO_TIME_ZONE,
        weekday: "short",
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
        hour12: false,
    });
    const parts = formatter.formatToParts(new Date(nowMs));
    const lookup = {};
    for (const part of parts) {
        lookup[part.type] = part.value;
    }
    const rawWeekday = ((_a = lookup.weekday) !== null && _a !== void 0 ? _a : "sun").slice(0, 3).toLowerCase();
    const weekdayKey = (_b = WEEKDAY_MAP[rawWeekday]) !== null && _b !== void 0 ? _b : "sunday";
    const idx = WEEKDAY_ORDER.indexOf(weekdayKey);
    const prevIdx = (idx + 6) % 7;
    const prevWeekdayKey = WEEKDAY_ORDER[prevIdx];
    const year = (_c = lookup.year) !== null && _c !== void 0 ? _c : "2026";
    const month = (_d = lookup.month) !== null && _d !== void 0 ? _d : "01";
    const day = (_e = lookup.day) !== null && _e !== void 0 ? _e : "01";
    const hourRaw = Number((_f = lookup.hour) !== null && _f !== void 0 ? _f : "0");
    const hour = hourRaw === 24 ? 0 : hourRaw;
    const minute = Number((_g = lookup.minute) !== null && _g !== void 0 ? _g : "0");
    return {
        dayKey: `${year}-${month}-${day}`,
        monthKey: `${year}-${month}`,
        weekdayKey,
        prevWeekdayKey,
        minutesSinceMidnight: hour * 60 + minute,
    };
}
function parseMinutes(timeStr) {
    if (typeof timeStr !== "string")
        return null;
    const match = timeStr.trim().match(/^(\d{1,2}):(\d{2})$/);
    if (!match)
        return null;
    const h = Number(match[1]);
    const m = Number(match[2]);
    if (!Number.isInteger(h) || !Number.isInteger(m))
        return null;
    if (h < 0 || h > 23 || m < 0 || m > 59)
        return null;
    return h * 60 + m;
}
function mapDayNumberToKey(dayOfWeek) {
    var _a;
    // Android ShiftEntity stores java.util.Calendar.DAY_OF_WEEK:
    // 1 = Sunday, 2 = Monday, ... 7 = Saturday.
    // Keep legacy numeric schedules aligned with that persisted contract.
    const mapping = {
        1: "sunday",
        2: "monday",
        3: "tuesday",
        4: "wednesday",
        5: "thursday",
        6: "friday",
        7: "saturday",
    };
    return (_a = mapping[dayOfWeek]) !== null && _a !== void 0 ? _a : "unknown";
}
function resolveDayKey(entry) {
    var _a, _b, _c, _d;
    if (typeof entry.dayKey === "string" && entry.dayKey.trim()) {
        return entry.dayKey.trim().toLowerCase();
    }
    const dayNameRaw = (_b = (_a = entry.dayName) !== null && _a !== void 0 ? _a : entry.day) !== null && _b !== void 0 ? _b : entry.weekday;
    if (typeof dayNameRaw === "string" && dayNameRaw.trim()) {
        const clean = dayNameRaw.trim().toLowerCase();
        for (const day of WEEKDAY_ORDER) {
            if (clean === day || clean.startsWith(day.slice(0, 3))) {
                return day;
            }
        }
    }
    const dayNum = Number((_d = (_c = entry.dayOfWeek) !== null && _c !== void 0 ? _c : entry.dayIndex) !== null && _d !== void 0 ? _d : entry.dayNumber);
    if (Number.isInteger(dayNum) && dayNum >= 1 && dayNum <= 7) {
        return mapDayNumberToKey(dayNum);
    }
    return null;
}
/**
 * Distinguishes an omitted weekday (legacy all-days schedule) from an explicitly
 * supplied but invalid weekday. Invalid values must never become all-days shifts.
 */
function hasInvalidExplicitDay(entry) {
    const dayFields = [
        "dayKey", "dayName", "day", "weekday",
        "dayOfWeek", "dayIndex", "dayNumber",
    ];
    const hasExplicitDay = dayFields.some((field) => {
        const value = entry[field];
        return value !== undefined && value !== null &&
            !(typeof value === "string" && value.trim() === "");
    });
    if (!hasExplicitDay)
        return false;
    const dayKey = resolveDayKey(entry);
    return !dayKey || !WEEKDAY_ORDER.includes(dayKey);
}
function isShiftListActive(shiftsRaw, currentDayKey, prevDayKey, currentMins) {
    var _a, _b, _c, _d;
    const parsed = [];
    for (const item of shiftsRaw) {
        if (!item || typeof item !== "object")
            continue;
        const obj = item;
        if (hasInvalidExplicitDay(obj))
            continue;
        const dayKey = resolveDayKey(obj);
        const startTime = String((_b = (_a = obj.startTime) !== null && _a !== void 0 ? _a : obj.start) !== null && _b !== void 0 ? _b : "09:00");
        const endTime = String((_d = (_c = obj.endTime) !== null && _c !== void 0 ? _c : obj.end) !== null && _d !== void 0 ? _d : "17:00");
        const isDayOff = obj.isDayOff === true || obj.enabled === false;
        parsed.push({ dayKey: dayKey !== null && dayKey !== void 0 ? dayKey : undefined, isDayOff, startTime, endTime });
    }
    // Check current day shifts
    for (const win of parsed) {
        if (win.dayKey && win.dayKey !== currentDayKey)
            continue;
        if (win.isDayOff)
            continue;
        const startM = parseMinutes(win.startTime);
        const endM = parseMinutes(win.endTime);
        if (startM === null || endM === null)
            continue;
        if (endM <= startM) {
            if (currentMins >= startM)
                return true;
        }
        else if (currentMins >= startM && currentMins < endM) {
            return true;
        }
    }
    // Check overnight spillover from yesterday's shifts
    for (const win of parsed) {
        if (win.dayKey !== prevDayKey)
            continue;
        if (win.isDayOff)
            continue;
        const startM = parseMinutes(win.startTime);
        const endM = parseMinutes(win.endTime);
        if (startM === null || endM === null)
            continue;
        if (endM <= startM && currentMins < endM) {
            return true;
        }
    }
    return false;
}
/**
 * Evaluates whether a schedule document places the captain inside an active
 * shift at the specified timestamp in Africa/Cairo timezone.
 * @param {Record<string, unknown>} scheduleDoc Schedule data document.
 * @param {number} nowMs Epoch milliseconds.
 * @return {{hasSchedule: boolean, isActive: boolean}} Evaluation outcome.
 */
function evaluateScheduleDocAtTime(scheduleDoc, nowMs) {
    var _a, _b, _c, _d;
    if (!scheduleDoc) {
        return { hasSchedule: false, isActive: false };
    }
    if (scheduleDoc.isPaused === true) {
        return { hasSchedule: true, isActive: false };
    }
    const ctx = getCairoTimeContext(nowMs);
    const weekly = scheduleDoc.weeklySchedule;
    if (weekly && typeof weekly === "object" && !Array.isArray(weekly)) {
        const weekMap = weekly;
        const hasDays = Object.keys(weekMap).length > 0;
        if (hasDays) {
            // Check previous day overnight spillovers first
            const prevEntry = weekMap[ctx.prevWeekdayKey];
            if (prevEntry && prevEntry.isDayOff !== true && Array.isArray(prevEntry.shifts)) {
                for (const s of prevEntry.shifts) {
                    if (!s || typeof s !== "object")
                        continue;
                    const slot = s;
                    const startM = parseMinutes((_a = slot.startTime) !== null && _a !== void 0 ? _a : slot.start);
                    const endM = parseMinutes((_b = slot.endTime) !== null && _b !== void 0 ? _b : slot.end);
                    if (startM !== null && endM !== null && endM <= startM) {
                        if (ctx.minutesSinceMidnight < endM) {
                            return { hasSchedule: true, isActive: true };
                        }
                    }
                }
            }
            // Check current day shifts
            const currEntry = weekMap[ctx.weekdayKey];
            if (currEntry && currEntry.isDayOff !== true && Array.isArray(currEntry.shifts)) {
                for (const s of currEntry.shifts) {
                    if (!s || typeof s !== "object")
                        continue;
                    const slot = s;
                    const startM = parseMinutes((_c = slot.startTime) !== null && _c !== void 0 ? _c : slot.start);
                    const endM = parseMinutes((_d = slot.endTime) !== null && _d !== void 0 ? _d : slot.end);
                    if (startM === null || endM === null)
                        continue;
                    if (endM <= startM) {
                        if (ctx.minutesSinceMidnight >= startM) {
                            return { hasSchedule: true, isActive: true };
                        }
                    }
                    else if (ctx.minutesSinceMidnight >= startM &&
                        ctx.minutesSinceMidnight < endM) {
                        return { hasSchedule: true, isActive: true };
                    }
                }
            }
            return { hasSchedule: true, isActive: false };
        }
    }
    const shiftsArray = Array.isArray(scheduleDoc.shifts)
        ? scheduleDoc.shifts
        : Array.isArray(scheduleDoc.schedule)
            ? scheduleDoc.schedule
            : null;
    if (shiftsArray && shiftsArray.length > 0) {
        return {
            hasSchedule: true,
            isActive: isShiftListActive(shiftsArray, ctx.weekdayKey, ctx.prevWeekdayKey, ctx.minutesSinceMidnight),
        };
    }
    return { hasSchedule: false, isActive: false };
}
/** Returns a stable key for the active shift or the shift starting within 30 minutes. */
function getScheduleShiftKeyAtTime(scheduleDoc, nowMs, readyWindowMinutes = 30) {
    var _a, _b, _c, _d, _e, _f;
    if (!scheduleDoc || scheduleDoc.isPaused === true)
        return null;
    const ctx = getCairoTimeContext(nowMs);
    const previousDate = (() => {
        const d = new Date(`${ctx.dayKey}T00:00:00Z`);
        d.setUTCDate(d.getUTCDate() - 1);
        return d.toISOString().slice(0, 10);
    })();
    const keyFor = (dateKey, dayKey, start) => `${dateKey}|${dayKey}|${String(start).padStart(4, "0")}`;
    const weekly = scheduleDoc.weeklySchedule;
    if (weekly && typeof weekly === "object" && !Array.isArray(weekly)) {
        const weekMap = weekly;
        const prev = weekMap[ctx.prevWeekdayKey];
        if (prev && prev.isDayOff !== true && Array.isArray(prev.shifts)) {
            for (const raw of prev.shifts) {
                if (!raw || typeof raw !== "object")
                    continue;
                const slot = raw;
                const start = parseMinutes((_a = slot.startTime) !== null && _a !== void 0 ? _a : slot.start);
                const end = parseMinutes((_b = slot.endTime) !== null && _b !== void 0 ? _b : slot.end);
                if (start !== null && end !== null && end <= start && ctx.minutesSinceMidnight < end) {
                    return keyFor(previousDate, ctx.prevWeekdayKey, start);
                }
            }
        }
        const current = weekMap[ctx.weekdayKey];
        if (!current || current.isDayOff === true || !Array.isArray(current.shifts))
            return null;
        for (const raw of current.shifts) {
            if (!raw || typeof raw !== "object")
                continue;
            const slot = raw;
            const start = parseMinutes((_c = slot.startTime) !== null && _c !== void 0 ? _c : slot.start);
            const end = parseMinutes((_d = slot.endTime) !== null && _d !== void 0 ? _d : slot.end);
            if (start === null || end === null)
                continue;
            const active = end > start
                ? ctx.minutesSinceMidnight >= start && ctx.minutesSinceMidnight < end
                : ctx.minutesSinceMidnight >= start;
            const minutesUntilStart = start - ctx.minutesSinceMidnight;
            if (active || (minutesUntilStart >= 0 && minutesUntilStart <= readyWindowMinutes)) {
                return keyFor(ctx.dayKey, ctx.weekdayKey, start);
            }
        }
        return null;
    }
    const rawShifts = Array.isArray(scheduleDoc.shifts)
        ? scheduleDoc.shifts
        : Array.isArray(scheduleDoc.schedule)
            ? scheduleDoc.schedule
            : [];
    for (const raw of rawShifts) {
        if (!raw || typeof raw !== "object")
            continue;
        const slot = raw;
        if (hasInvalidExplicitDay(slot))
            continue;
        const dayKey = resolveDayKey(slot);
        if (slot.isDayOff === true || slot.enabled === false)
            continue;
        const start = parseMinutes((_e = slot.startTime) !== null && _e !== void 0 ? _e : slot.start);
        const end = parseMinutes((_f = slot.endTime) !== null && _f !== void 0 ? _f : slot.end);
        if (start === null || end === null)
            continue;
        if (dayKey === ctx.prevWeekdayKey && end <= start && ctx.minutesSinceMidnight < end) {
            return keyFor(previousDate, ctx.prevWeekdayKey, start);
        }
        if (dayKey && dayKey !== ctx.weekdayKey)
            continue;
        const active = end > start
            ? ctx.minutesSinceMidnight >= start && ctx.minutesSinceMidnight < end
            : ctx.minutesSinceMidnight >= start;
        const minutesUntilStart = start - ctx.minutesSinceMidnight;
        if (active || (minutesUntilStart >= 0 && minutesUntilStart <= readyWindowMinutes)) {
            return keyFor(ctx.dayKey, ctx.weekdayKey, start);
        }
    }
    return null;
}
/** Resolves the canonical schedule key for the active or imminent shift. */
async function getCaptainShiftKeyAtTime(db, captainUid, captainData, nowMs) {
    var _a, _b;
    const direct = await db.collection("captain_schedules").doc(captainUid).get();
    if (direct.exists) {
        const data = (_a = direct.data()) !== null && _a !== void 0 ? _a : {};
        const directKey = getScheduleShiftKeyAtTime(data, nowMs);
        if (directKey)
            return directKey;
        const sub = await db.collection("captain_schedules").doc(captainUid).collection("shifts").get();
        if (!sub.empty) {
            const subKey = getScheduleShiftKeyAtTime({ shifts: sub.docs.map((doc) => { var _a; return (_a = doc.data()) !== null && _a !== void 0 ? _a : {}; }) }, nowMs);
            if (subKey)
                return subKey;
        }
        if (evaluateScheduleDocAtTime(data, nowMs).hasSchedule)
            return null;
    }
    const query = await db.collection("captain_schedules").where("captainId", "==", captainUid).limit(5).get();
    if (!query.empty) {
        for (const doc of query.docs) {
            const key = getScheduleShiftKeyAtTime((_b = doc.data()) !== null && _b !== void 0 ? _b : {}, nowMs);
            if (key)
                return key;
        }
        return null;
    }
    return getScheduleShiftKeyAtTime(captainData, nowMs);
}
/**
 * Checks whether the captain is within the 30-minute pre-shift readiness window
 * using Africa/Cairo local time. Only today's upcoming shift can be confirmed.
 */
function isScheduleWithinReadyWindow(scheduleDoc, nowMs, windowMinutes = 30) {
    if (!scheduleDoc || scheduleDoc.isPaused === true)
        return false;
    const ctx = getCairoTimeContext(nowMs);
    const weekly = scheduleDoc.weeklySchedule;
    if (weekly && typeof weekly === "object" && !Array.isArray(weekly)) {
        const weekMap = weekly;
        const current = weekMap[ctx.weekdayKey];
        if (!current || current.isDayOff === true || !Array.isArray(current.shifts))
            return false;
        return current.shifts.some((raw) => {
            var _a;
            if (!raw || typeof raw !== "object")
                return false;
            const slot = raw;
            const start = parseMinutes((_a = slot.startTime) !== null && _a !== void 0 ? _a : slot.start);
            if (start === null)
                return false;
            const minutesUntilStart = start - ctx.minutesSinceMidnight;
            return minutesUntilStart >= 0 && minutesUntilStart <= windowMinutes;
        });
    }
    const shiftsArray = Array.isArray(scheduleDoc.shifts)
        ? scheduleDoc.shifts
        : Array.isArray(scheduleDoc.schedule)
            ? scheduleDoc.schedule
            : [];
    return shiftsArray.some((raw) => {
        var _a;
        if (!raw || typeof raw !== "object")
            return false;
        const slot = raw;
        if (hasInvalidExplicitDay(slot))
            return false;
        const dayKey = resolveDayKey(slot);
        if (dayKey && dayKey !== ctx.weekdayKey)
            return false;
        if (slot.isDayOff === true || slot.enabled === false)
            return false;
        const start = parseMinutes((_a = slot.startTime) !== null && _a !== void 0 ? _a : slot.start);
        if (start === null)
            return false;
        const minutesUntilStart = start - ctx.minutesSinceMidnight;
        return minutesUntilStart >= 0 && minutesUntilStart <= windowMinutes;
    });
}
/**
 * Resolves the canonical captain schedule and verifies the pre-shift Ready window.
 */
async function isCaptainWithinReadyWindow(db, captainUid, captainData, nowMs) {
    var _a, _b;
    const directSchedule = await db.collection("captain_schedules").doc(captainUid).get();
    if (directSchedule.exists) {
        const data = (_a = directSchedule.data()) !== null && _a !== void 0 ? _a : {};
        if (isScheduleWithinReadyWindow(data, nowMs))
            return true;
        const subSnap = await db.collection("captain_schedules").doc(captainUid).collection("shifts").get();
        if (!subSnap.empty && isScheduleWithinReadyWindow({
            shifts: subSnap.docs.map((doc) => { var _a; return (_a = doc.data()) !== null && _a !== void 0 ? _a : {}; }),
        }, nowMs))
            return true;
        if (evaluateScheduleDocAtTime(data, nowMs).hasSchedule)
            return false;
    }
    const querySnap = await db.collection("captain_schedules")
        .where("captainId", "==", captainUid).limit(5).get();
    if (!querySnap.empty) {
        for (const doc of querySnap.docs) {
            if (isScheduleWithinReadyWindow((_b = doc.data()) !== null && _b !== void 0 ? _b : {}, nowMs))
                return true;
        }
        return false;
    }
    return isScheduleWithinReadyWindow(captainData, nowMs);
}
/**
 * Checks whether the captain is currently inside an active shift using
 * captain_schedules/{uid}, embedded captain doc schedule, or subcollections.
 * @param {DatabaseLike} db Firestore database interface.
 * @param {string} captainUid Captain Firebase UID.
 * @param {Record<string, unknown>} captainData Captain document fields.
 * @param {number} nowMs Current epoch milliseconds.
 * @return {Promise<boolean>} True if captain has an active shift right now.
 */
async function isCaptainInActiveShift(db, captainUid, captainData, nowMs) {
    var _a, _b;
    // 1. Primary source: captain_schedules/{uid}
    const directSchedule = await db
        .collection("captain_schedules")
        .doc(captainUid)
        .get();
    if (directSchedule.exists) {
        const evalRes = evaluateScheduleDocAtTime(directSchedule.data(), nowMs);
        if (evalRes.hasSchedule) {
            if (!evalRes.isActive)
                return false;
            if (captainData.workStatus === "working") {
                const currentKey = getScheduleShiftKeyAtTime((_a = directSchedule.data()) !== null && _a !== void 0 ? _a : {}, nowMs);
                return Boolean(currentKey) &&
                    captainData.readyShiftKey === currentKey &&
                    captainData.workingShiftKey === currentKey;
            }
            return true;
        }
        // Check subcollection captain_schedules/{uid}/shifts
        const subSnap = await db
            .collection("captain_schedules")
            .doc(captainUid)
            .collection("shifts")
            .get();
        if (!subSnap.empty) {
            const shifts = subSnap.docs.map((d) => { var _a; return (_a = d.data()) !== null && _a !== void 0 ? _a : {}; });
            const ctx = getCairoTimeContext(nowMs);
            const active = isShiftListActive(shifts, ctx.weekdayKey, ctx.prevWeekdayKey, ctx.minutesSinceMidnight);
            if (!active)
                return false;
            if (captainData.workStatus === "working") {
                const currentKey = getScheduleShiftKeyAtTime({ shifts }, nowMs);
                return Boolean(currentKey) &&
                    captainData.readyShiftKey === currentKey &&
                    captainData.workingShiftKey === currentKey;
            }
            return true;
        }
    }
    // 2. Query captain_schedules where captainId == uid
    const querySnap = await db
        .collection("captain_schedules")
        .where("captainId", "==", captainUid)
        .limit(5)
        .get();
    if (!querySnap.empty) {
        for (const doc of querySnap.docs) {
            const evalRes = evaluateScheduleDocAtTime(doc.data(), nowMs);
            if (evalRes.hasSchedule) {
                if (!evalRes.isActive)
                    return false;
                if (captainData.workStatus === "working") {
                    const currentKey = getScheduleShiftKeyAtTime((_b = doc.data()) !== null && _b !== void 0 ? _b : {}, nowMs);
                    return Boolean(currentKey) &&
                        captainData.readyShiftKey === currentKey &&
                        captainData.workingShiftKey === currentKey;
                }
                return true;
            }
        }
    }
    // 3. Fallback: embedded schedule inside captains/{uid}
    const embeddedEval = evaluateScheduleDocAtTime(captainData, nowMs);
    if (embeddedEval.hasSchedule) {
        if (!embeddedEval.isActive)
            return false;
        if (captainData.workStatus === "working") {
            const currentKey = getScheduleShiftKeyAtTime(captainData, nowMs);
            return Boolean(currentKey) &&
                captainData.readyShiftKey === currentKey &&
                captainData.workingShiftKey === currentKey;
        }
        return true;
    }
    // No active schedule configured -> captain cannot receive/accept orders
    return false;
}
//# sourceMappingURL=shifts.js.map