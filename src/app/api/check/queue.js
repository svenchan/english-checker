// One Node process only. On Vercel, concurrent requests that land on the same
// Fluid instance share this queue, and every other instance has its own.
// 8 in-flight checks lets one instance finish about 40 submissions in a minute
// when each check takes around 10–12 seconds (40 * 12 / 60 = 8). A larger cap
// would be multiplied by the number of instances and is more likely to make
// Groq return 429.
export const CHECK_QUEUE_CONCURRENCY = 8;

export function createRequestQueue({ concurrency = CHECK_QUEUE_CONCURRENCY } = {}) {
  if (!Number.isInteger(concurrency) || concurrency < 1) {
    throw new Error("Queue concurrency must be a positive integer");
  }

  let active = 0;
  const waiting = [];

  const startNext = () => {
    while (active < concurrency && waiting.length > 0) {
      const job = waiting.shift();
      active += 1;
      Promise.resolve()
        .then(() => job.handler(job.req))
        .then(job.resolve, job.reject)
        .finally(() => {
          active -= 1;
          startNext();
        });
    }
  };

  return {
    enqueue(req, handler) {
      return new Promise((resolve, reject) => {
        waiting.push({ req, handler, resolve, reject });
        startNext();
      });
    }
  };
}

const queue = createRequestQueue();

export function enqueue(req, handler) {
  return queue.enqueue(req, handler);
}
