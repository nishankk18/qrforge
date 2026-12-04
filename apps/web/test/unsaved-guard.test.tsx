/**
 * Unsaved-changes guard: the route-blocking rule, and that pages using the guard render both inside the app's data
 * router (where useBlocker is active) and inside a plain <MemoryRouter> (tests, where it is skipped).
 */
import { renderToString } from 'react-dom/server';
import { MemoryRouter, RouterProvider, createMemoryRouter } from 'react-router';
import { describe, expect, it } from 'vitest';
import { shouldBlockLeave, useUnsavedChangesGuard } from '../src/app/components/codes/useUnsavedChangesGuard';
import { ConfirmProvider, ToastProvider } from '../src/app/ui';

describe('shouldBlockLeave', () => {
  const base = { dirty: true, now: 1_000, bypassUntil: 0, currentPathname: '/codes/abc', nextPathname: '/' };

  it('blocks leaving the page while there are unsaved edits', () => {
    expect(shouldBlockLeave(base)).toBe(true);
    expect(shouldBlockLeave({ ...base, nextPathname: '/codes/other' })).toBe(true);
  });

  it('never blocks without edits, for ?tab= switches on the same page, or right after "Leave"', () => {
    expect(shouldBlockLeave({ ...base, dirty: false })).toBe(false);
    expect(shouldBlockLeave({ ...base, nextPathname: '/codes/abc' })).toBe(false);
    expect(shouldBlockLeave({ ...base, bypassUntil: 5_000 })).toBe(false);
    expect(shouldBlockLeave({ ...base, bypassUntil: 1_000 })).toBe(true);
  });
});

function Editor({ dirty }: { dirty: boolean }) {
  useUnsavedChangesGuard(dirty);
  return <p>{dirty ? 'editor dirty' : 'editor clean'}</p>;
}

const wrap = (node: React.ReactNode) => (
  <ToastProvider>
    <ConfirmProvider>{node}</ConfirmProvider>
  </ToastProvider>
);

describe('useUnsavedChangesGuard', () => {
  it('works inside the data router the app uses (useBlocker active)', () => {
    const router = createMemoryRouter([{ path: '*', element: <Editor dirty /> }], {
      initialEntries: ['/codes/abc'],
    });
    const html = renderToString(wrap(<RouterProvider router={router} />));
    expect(html).toContain('editor dirty');
  });

  it('works inside a plain MemoryRouter (route blocker skipped)', () => {
    const html = renderToString(
      wrap(
        <MemoryRouter initialEntries={['/codes/abc']}>
          <Editor dirty={false} />
        </MemoryRouter>,
      ),
    );
    expect(html).toContain('editor clean');
  });

  it('a data router blocks a dirty route change until the blocker is resolved', async () => {
    // The same blocker contract the hook relies on, exercised on the router object itself.
    const router = createMemoryRouter([{ path: '*', element: null }], { initialEntries: ['/codes/abc'] });
    let dirty = true;
    router.getBlocker('k', ({ currentLocation, nextLocation }) =>
      shouldBlockLeave({
        dirty,
        now: Date.now(),
        bypassUntil: 0,
        currentPathname: currentLocation.pathname,
        nextPathname: nextLocation.pathname,
      }),
    );
    await router.navigate('/');
    expect(router.state.location.pathname).toBe('/codes/abc');
    expect(router.state.blockers.get('k')?.state).toBe('blocked');
    router.state.blockers.get('k')?.reset?.();
    dirty = false;
    await router.navigate('/');
    expect(router.state.location.pathname).toBe('/');
    router.deleteBlocker('k');
    router.dispose();
  });
});
