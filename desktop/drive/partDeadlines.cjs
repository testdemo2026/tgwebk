// Only count PUTs already on the wire. Different files of the same transfer
// account share the uplink, but queued reads and unrelated accounts do not.
function createPartDeadlines(now = () => performance.now()) {
  const groups = new Map();
  return function watch(scope, budget) {
    let group = groups.get(scope);
    if(!group) groups.set(scope, group = {requests: new Set(), nextProbe: 0});
    const request = {start: now(), budget, crowded: false};
    group.requests.add(request);
    const controller = new AbortController();
    let timer = setTimeout(check, budget);

    function check() {
      const time = now();
      const age = time - request.start;
      let shared = false;
      for(const other of group.requests) {
        if(other === request || time - other.start < other.budget / 2) continue;
        shared = request.crowded = other.crowded = true;
      }
      // Give a slow cohort at least one more budget. Recheck if only one
      // straggler remains, and stagger probes if the whole link stays stuck.
      let delay = 0;
      if(request.crowded) {
        if(age < budget * 2) delay = budget * 2 - age;
        else if(shared && age < budget * 3) delay = Math.min(5000, budget * 3 - age);
        else delay = group.nextProbe - time;
      }
      if(delay > 0 && age < 120000) {
        timer = setTimeout(check, Math.ceil(Math.min(delay, 120000 - age)));
        return;
      }
      if(request.crowded) group.nextProbe = time + 3000;
      controller.abort();
    }

    return {
      signal: controller.signal,
      finish() {
        clearTimeout(timer);
        group.requests.delete(request);
        if(!group.requests.size) groups.delete(scope);
      }
    };
  };
}

module.exports = {createPartDeadlines};
