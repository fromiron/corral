export function watchPeer(
  send: (message: { type: 'health-ping' | 'health-pong' }) => void,
  report: () => void,
) {
  let waiting = 0;
  const timer = setInterval(() => {
    waiting++;
    if (waiting === 1) send({ type: 'health-ping' });
    if (waiting === 6) report();
  }, 2000);
  timer.unref();
  return {
    receive(message: unknown) {
      if (!message || typeof message !== 'object' || !('type' in message)) return;
      if (message.type === 'health-ping') send({ type: 'health-pong' });
      if (message.type === 'health-pong') waiting = 0;
    },
    dispose: () => clearInterval(timer),
  };
}
