function iso(value) {
  if (value instanceof Date) return value.toISOString();
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return String(value);
  return date.toISOString();
}

/**
 * In-memory stand-in for the guest daily check statement.
 * Reserve bindings, in order: sessionId, now, resetAt, timeZone, localDay, cap.
 * Read bindings, in order: sessionId, now.
 * Release bindings, in order: sessionId, resetAt.
 */
export function createGuestDailyDb() {
  const rows = new Map();
  const calls = [];
  let failure = null;

  function openRow(sessionId, nowMs) {
    let open = null;
    for (const row of rows.values()) {
      if (row.sessionId !== sessionId) continue;
      const resetMs = new Date(row.resetAt).getTime();
      if (resetMs > nowMs && (!open || resetMs > new Date(open.resetAt).getTime())) {
        open = row;
      }
    }
    return open;
  }

  const sql = async (strings, ...values) => {
    const text = strings.join(" ").replace(/\s+/g, " ").trim().toLowerCase();
    calls.push({ text, values: [...values] });
    if (failure) throw failure;

    if (text.includes("insert into")) {
      const sessionId = String(values[0]);
      const nowMs = new Date(values[1]).getTime();
      const requestedReset = iso(values[2]);
      const timeZone = String(values[3]);
      const localDay = String(values[4]);
      const cap = Number(values[5]);
      const open = openRow(sessionId, nowMs);
      const resetAt = open ? open.resetAt : requestedReset;
      const zone = open ? open.timeZone : timeZone;
      const day = open ? open.localDay : localDay;
      const key = `${sessionId}\0${resetAt}`;
      const current = rows.get(key);
      if (!current) {
        const created = { sessionId, resetAt, timeZone: zone, localDay: day, count: 1 };
        rows.set(key, created);
        return [{
          count: 1,
          reset_at: resetAt,
          time_zone: zone,
          local_day: day,
          reserved: true
        }];
      }
      if (current.count < cap) {
        current.count += 1;
        return [{
          count: current.count,
          reset_at: current.resetAt,
          time_zone: current.timeZone,
          local_day: current.localDay,
          reserved: true
        }];
      }
      return [{
        count: current.count,
        reset_at: current.resetAt,
        time_zone: current.timeZone,
        local_day: current.localDay,
        reserved: false
      }];
    }

    if (text.includes("update public.guest_daily_check_counts")) {
      const sessionId = String(values[0]);
      const resetAt = iso(values[1]);
      const current = rows.get(`${sessionId}\0${resetAt}`);
      if (!current || current.count <= 0) return [];
      current.count -= 1;
      return [{ count: current.count, reset_at: current.resetAt }];
    }

    if (text.includes("select")) {
      const sessionId = String(values[0]);
      const nowMs = new Date(values[1]).getTime();
      const open = openRow(sessionId, nowMs);
      if (!open) return [];
      return [{
        count: open.count,
        reset_at: open.resetAt,
        time_zone: open.timeZone,
        local_day: open.localDay
      }];
    }

    return [];
  };

  return {
    sql,
    calls,
    rows,
    fail(error) {
      failure = error;
    }
  };
}
