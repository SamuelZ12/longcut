import { afterEach, expect, it, vi } from 'vitest';
import { AbortManager, requestDeadline } from '@/lib/promise-utils';

afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

it.each([true, false])('follows the parent on platforms without AbortSignal.any (already cancelled=%s)', already => {
  vi.useFakeTimers();
  const controller = new AbortController();
  const remove = vi.spyOn(controller.signal, 'removeEventListener');
  const reason = new Error('left video');
  vi.stubGlobal('AbortSignal', class {});
  if (already) controller.abort(reason);
  const { signal, close } = requestDeadline(250, controller.signal);
  if (!already) controller.abort(reason);
  expect(signal.reason).toBe(reason);
  close();
  expect(remove).toHaveBeenCalledWith('abort', expect.any(Function));
  expect(vi.getTimerCount()).toBe(0);
});

it('releases a background request when setup fails before returning its promise', async () => {
  vi.useFakeTimers();
  const log = vi.spyOn(console, 'error').mockImplementation(() => {});
  const work = vi.fn((_signal: AbortSignal): Promise<void> => { throw new Error('setup failed'); });
  await new AbortManager().background('example', 1000, work);
  expect(work.mock.calls[0][0].aborted).toBe(true);
  expect(log).toHaveBeenCalledOnce();
  expect(vi.getTimerCount()).toBe(0);
});
