/**
 * Very small in-memory telemetry so you can confirm traffic is hitting the proxy.
 * Not persisted; resets on restart.
 */
const telemetryState = {
    totalRequests: 0,
    errors: 0,
    // Maps: a user or provider may have any name, "__proto__" included
    perProvider: new Map(),
    perUser: new Map(),
    lastRequestAt: null
};

export function recordRequest(providerName, ok = true, userId = 'anonymous') {
    telemetryState.totalRequests += 1;
    telemetryState.lastRequestAt = new Date().toISOString();

    if (!ok) {
        telemetryState.errors += 1;
    }
    count(telemetryState.perProvider, providerName, ok);
    count(telemetryState.perUser, userId, ok);
}

function count(counters, name, ok) {
    const counter = counters.get(name) || { requests: 0, errors: 0, lastRequestAt: null };
    counter.requests += 1;
    counter.lastRequestAt = telemetryState.lastRequestAt;
    if (!ok) {
        counter.errors += 1;
    }
    counters.set(name, counter);
}

export function getTelemetry() {
    return {
        ...telemetryState,
        perProvider: Object.fromEntries(telemetryState.perProvider),
        perUser: Object.fromEntries(telemetryState.perUser),
    };
}
