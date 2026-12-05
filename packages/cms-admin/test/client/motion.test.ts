// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { enter, exit, leave, pulse, reducedMotion, stagger, STAGGER_MAX, STAGGER_STEP } from '../../src/client/motion';

function fakeAnimatable() {
  const el = document.createElement('div');
  const listeners: Record<string, () => void> = {};
  const anim = {
    cancel: vi.fn(),
    addEventListener: (t: string, fn: () => void) => (listeners[t] = fn),
  };
  const animate = vi.fn(() => anim);
  (el as unknown as { animate: unknown }).animate = animate;
  return { el, animate, anim, listeners };
}

function mockReduced(matches: boolean) {
  vi.stubGlobal('matchMedia', (q: string) => ({ matches: matches && q.includes('reduce') }));
}

afterEach(() => vi.unstubAllGlobals());

describe('motion', () => {
  it('reducedMotion se lee en cada llamada', () => {
    mockReduced(false);
    expect(reducedMotion()).toBe(false);
    mockReduced(true);
    expect(reducedMotion()).toBe(true);
  });

  it('no anima con reduced motion', async () => {
    mockReduced(true);
    const { el, animate } = fakeAnimatable();
    enter(el, 'fadeUp');
    stagger([el], 'pop');
    pulse(el);
    await exit(el);
    expect(animate).not.toHaveBeenCalled();
  });

  it('no rompe sin element.animate', async () => {
    mockReduced(false);
    const el = document.createElement('div');
    document.body.append(el);
    expect(() => enter(el, 'fade')).not.toThrow();
    await expect(exit(el)).resolves.toBeUndefined();
    await leave(el);
    expect(el.isConnected).toBe(false);
  });

  it('enter usa fill backwards', () => {
    mockReduced(false);
    const { el, animate } = fakeAnimatable();
    enter(el, 'fadeUp');
    expect(animate).toHaveBeenCalledOnce();
    const calls = animate.mock.calls as unknown as [unknown, KeyframeAnimationOptions][];
    expect(calls[0]![1].fill).toBe('backwards');
  });

  it('stagger limita la demora', () => {
    mockReduced(false);
    const items = Array.from({ length: 20 }, fakeAnimatable);
    stagger(items.map((i) => i.el), 'fadeUp');
    const delay = (n: number) => (items[n]!.animate.mock.calls as unknown as [unknown, KeyframeAnimationOptions][])[0]![1].delay;
    expect(delay(1)).toBe(STAGGER_STEP);
    expect(delay(STAGGER_MAX)).toBe(STAGGER_MAX * STAGGER_STEP);
    expect(delay(19)).toBe(STAGGER_MAX * STAGGER_STEP);
  });

  it('exit resuelve al terminar y al cancelar', async () => {
    mockReduced(false);
    const a = fakeAnimatable();
    const p = exit(a.el);
    a.listeners.finish!();
    await expect(p).resolves.toBeUndefined();
    const b = fakeAnimatable();
    const q = exit(b.el);
    b.listeners.cancel!();
    await expect(q).resolves.toBeUndefined();
  });

  it('el signal abortado cancela', () => {
    mockReduced(false);
    const { el, anim } = fakeAnimatable();
    const ac = new AbortController();
    enter(el, 'fade', { signal: ac.signal });
    ac.abort();
    expect(anim.cancel).toHaveBeenCalled();
  });
});

describe('revealWords', () => {
  it('parte en palabras y conserva el texto accesible', async () => {
    const { revealWords } = await import('../../src/client/motion');
    mockReduced(false);
    const el = document.createElement('h3');
    el.textContent = 'Datos del negocio';
    (el as unknown as { animate: unknown }).animate = () => ({ cancel() {}, addEventListener() {}, finished: Promise.resolve() });
    revealWords(el);
    const spans = el.querySelectorAll('span');
    expect(spans.length).toBe(3);
    expect(spans[0]!.getAttribute('aria-hidden')).toBe('true');
    expect(el.getAttribute('aria-label')).toBe('Datos del negocio');
    expect(el.textContent).toBe('Datos del negocio');
  });

  it('con reduced motion deja el texto plano', async () => {
    const { revealWords } = await import('../../src/client/motion');
    mockReduced(true);
    const el = document.createElement('h3');
    el.textContent = 'Datos del negocio';
    (el as unknown as { animate: unknown }).animate = vi.fn();
    revealWords(el);
    expect(el.querySelector('span')).toBeNull();
    expect(el.hasAttribute('aria-label')).toBe(false);
  });
});
