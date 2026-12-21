// Import from a scratch walk after verify-corral's Doctor checks.
import assert from 'node:assert/strict';

// Hold the first matching API reply until inspect finishes. The server sees the write once.
export async function withWriteReply(
  page,
  { method, path, status, drop = false },
  act,
  inspect = async () => {},
) {
  const studio = new URL(page.url());
  const target = new URL(path, studio);
  assert(
    studio.protocol === 'http:' &&
      ['localhost', '127.0.0.1'].includes(studio.hostname) &&
      path === target.pathname &&
      path.startsWith('/api/v1/'),
    'Use an exact local Studio API path',
  );
  assert(['POST', 'PUT', 'PATCH', 'DELETE'].includes(method), 'Expected a write method');
  assert(Number.isInteger(status) && status >= 200 && status <= 599, 'Expected an HTTP status');
  const matches = (url) => url.href === target.href;
  const hit = Promise.withResolvers();
  const done = Promise.withResolvers();
  let held;
  let reply;
  const handler = (route) => {
    if (held || route.request().method() !== method) return route.fallback();
    held = route;
    hit.resolve(route);
    return done.promise;
  };
  await page.route(matches, handler);
  const deadline = Promise.withResolvers();
  const timer = setTimeout(() => deadline.reject(new Error('Write check timed out')), 15_000);
  const withinLimit = (work) => Promise.race([work, deadline.promise]);
  try {
    const [route] = await withinLimit(Promise.all([hit.promise, Promise.resolve().then(act)]));
    reply = await withinLimit(route.fetch({ maxRedirects: 0, maxRetries: 0, timeout: 10_000 }));
    assert.equal(reply.status(), status, 'Unexpected response to the write');
    await withinLimit(Promise.resolve().then(inspect));
  } finally {
    clearTimeout(timer);
    try {
      if (held) {
        if (!reply || (drop && reply.status() === status)) await held.abort('failed');
        else await held.fulfill({ response: reply });
      }
    } finally {
      done.resolve();
      await page.unroute(matches, handler);
    }
  }
}

// Sample the visible part of the virtual list. A row mounted in overscan doesn't count.
export async function timelineKeys(timeline, attribute, direction, maxSteps = 80) {
  assert(['data-meeting-answer', 'data-chat-item'].includes(attribute));
  assert(['up', 'down'].includes(direction));
  assert(Number.isSafeInteger(maxSteps) && maxSteps > 0, 'Invalid scroll limit');
  const up = direction === 'up';
  const seen = new Set();
  await timeline.hover();
  for (let i = 0; i < maxSteps; i++) {
    const { keys, top, bottom, height } = await timeline.evaluate(async (list, attr) => {
      // The scroll event and the virtualizer's render can land in different frames.
      for (let frame = 0; frame < 3; frame++) await new Promise(requestAnimationFrame);
      const box = list.getBoundingClientRect();
      const keys = [];
      for (const row of list.querySelectorAll('[' + attr + ']')) {
        const rect = row.getBoundingClientRect();
        const y1 = Math.max(box.top, rect.top, 0);
        const y2 = Math.min(box.bottom, rect.bottom, innerHeight);
        if (y2 <= y1 || !row.checkVisibility({ opacityProperty: true, visibilityProperty: true }))
          continue;
        const hit = document.elementFromPoint(rect.left + rect.width / 2, (y1 + y2) / 2);
        if (hit && row.contains(hit)) keys.push(row.getAttribute(attr));
      }
      return {
        keys,
        top: list.scrollTop <= 1,
        bottom: list.scrollHeight - list.clientHeight - list.scrollTop <= 1,
        height: list.clientHeight,
      };
    }, attribute);
    if (!i) assert(up ? bottom : top, 'Start at the opposite end of the timeline');
    assert.equal(keys.length, new Set(keys).size, 'Duplicate visible timeline identity');
    for (const key of keys) seen.add(key);
    if (up ? top : bottom) return [...seen];
    await timeline.page().mouse.wheel(0, ((up ? -1 : 1) * height) / 2);
  }
  throw new Error('Timeline edge not reached within the scroll limit');
}

// Time from the real input event to a paint opportunity for a newly visible marker.
export async function firstFeedback(trigger, selector, key) {
  const probe = await trigger.evaluateHandle(
    (el, { selector, key }) => {
      const visible = () => {
        const node = document.querySelector(selector);
        if (!node?.checkVisibility({ opacityProperty: true, visibilityProperty: true }))
          return false;
        const r = node.getBoundingClientRect();
        return (
          r.width > 1 &&
          r.height > 1 &&
          r.bottom > 0 &&
          r.top < innerHeight &&
          r.right > 0 &&
          r.left < innerWidth
        );
      };
      if (visible()) throw new Error('Feedback marker already visible');
      const result = Promise.withResolvers();
      const type = key ? 'keydown' : 'click';
      let frame;
      const start = (event) => {
        if (!event.isTrusted || event.isComposing || event.repeat || (key && event.key !== key))
          return;
        el.removeEventListener(type, start, true);
        if (visible()) return result.resolve(null);
        const sample = () => {
          frame = requestAnimationFrame(
            visible() ? (now) => result.resolve(now - event.timeStamp) : sample,
          );
        };
        frame = requestAnimationFrame(sample);
      };
      const timer = setTimeout(() => result.resolve(null), 5_000);
      el.addEventListener(type, start, true);
      return {
        value: result.promise,
        stop() {
          clearTimeout(timer);
          cancelAnimationFrame(frame);
          el.removeEventListener(type, start, true);
        },
      };
    },
    { selector, key },
  );
  try {
    if (key) await trigger.press(key);
    else await trigger.click();
    const elapsed = await probe.evaluate((watch) => watch.value);
    assert(elapsed !== null, 'Did not observe the input and its feedback within five seconds');
    return elapsed;
  } finally {
    await probe.evaluate((watch) => watch.stop());
    await probe.dispose();
  }
}
