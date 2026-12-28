import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

// vite.config.ts resolves '../../timer' to timer/index.ios.ts (where NSTimer is undefined).
// Bind it to standard JS timers matching timer/index.windows.ts so timer-driven gestures run for real.
vi.mock('../../timer', () => ({
	setTimeout: (cb: () => void, ms?: number) => globalThis.setTimeout(cb, ms),
	clearTimeout: (id: any) => globalThis.clearTimeout(id),
}));

import { GesturesObserver, GestureTypes, isHovered } from './index.windows';

function createMockNativeElement(options?: { throwOnAddHandlerEvent?: string }) {
	const handlers = new Map<string, Set<(...args: any[]) => void>>();
	const el: any = {
		Background: {},
		PointerPressed: null,
		PointerMoved: null,
		PointerReleased: null,
		PointerCanceled: null,
		PointerCaptureLost: null,
		PointerEntered: null,
		PointerExited: null,
		RightTapped: null,
		_handlers: handlers,
		AddHandler(ev: string, del: (...args: any[]) => void) {
			if (options?.throwOnAddHandlerEvent && ev === options.throwOnAddHandlerEvent) {
				throw new Error(`AddHandler failed for ${ev}`);
			}
			let set = handlers.get(ev);
			if (!set) {
				set = new Set();
				handlers.set(ev, set);
			}
			set.add(del);
		},
		RemoveHandler(ev: string, del: (...args: any[]) => void) {
			handlers.get(ev)?.delete(del);
		},
		fire(ev: string, args: any) {
			const set = handlers.get(ev);
			if (set && set.size > 0) {
				for (const fn of Array.from(set)) {
					fn(el, args);
				}
			}
			const prop = el[ev];
			if (typeof prop === 'function') {
				prop(el, args);
			}
		},
	};
	return el;
}

function createMockView(native: any) {
	const listeners = new Map<string, Set<(...args: any[]) => void>>();
	const observersByType = new Map<GestureTypes, GesturesObserver[]>();
	const events: string[] = [];
	const visualStates = new Set<string>();
	const view: any = {
		isLoaded: true,
		nativeViewProtected: native,
		_events: events,
		_visualStates: visualStates,
		on(ev: string, fn: (...args: any[]) => void) {
			let set = listeners.get(ev);
			if (!set) {
				set = new Set();
				listeners.set(ev, set);
			}
			set.add(fn);
		},
		off(ev: string, fn: (...args: any[]) => void) {
			listeners.get(ev)?.delete(fn);
		},
		emitLifecycle(ev: string) {
			for (const fn of Array.from(listeners.get(ev) ?? [])) {
				fn();
			}
		},
		notify(data: any) {
			events.push(data.eventName);
		},
		_addVisualState(state: string) {
			visualStates.add(state);
		},
		_removeVisualState(state: string) {
			visualStates.delete(state);
		},
		getGestureObservers(type: GestureTypes) {
			return observersByType.get(type) ?? [];
		},
		_registerObserver(type: GestureTypes, obs: GesturesObserver) {
			const list = observersByType.get(type) ?? [];
			list.push(obs);
			observersByType.set(type, list);
		},
	};
	return view;
}

function pointerEvent(id: number, x: number, y: number, timestampUs: number) {
	return {
		Pointer: { PointerId: id, IsInContact: true },
		Timestamp: timestampUs,
		GetCurrentPoint: () => ({ Position: { X: x, Y: y } }),
	};
}

describe('Windows gestures (pointer cancel, hover preservation, double-tap)', () => {
	const prevGlobals = {
		Microsoft: (globalThis as any).Microsoft,
		NSWinRT: (globalThis as any).NSWinRT,
	};

	beforeEach(() => {
		vi.useFakeTimers();
		vi.setSystemTime(new Date(10_000));
		(globalThis as any).NSWinRT = {
			asDelegate: (_type: string, fn: any) => fn,
		};
		(globalThis as any).Microsoft = {
			UI: {
				Xaml: {
					UIElement: {
						PointerPressedEvent: 'PointerPressed',
						PointerMovedEvent: 'PointerMoved',
						PointerReleasedEvent: 'PointerReleased',
						PointerCanceledEvent: 'PointerCanceled',
						PointerCaptureLostEvent: 'PointerCaptureLost',
						RightTappedEvent: 'RightTapped',
						PointerEnteredEvent: 'PointerEntered',
						PointerExitedEvent: 'PointerExited',
					},
					Media: {
						SolidColorBrush: class SolidColorBrush {
							constructor(public color: any) {}
						},
					},
				},
			},
		};
	});

	afterEach(() => {
		vi.useRealTimers();
		(globalThis as any).Microsoft = prevGlobals.Microsoft;
		(globalThis as any).NSWinRT = prevGlobals.NSWinRT;
	});

	it('fires longPress after 500ms when uncanceled, and cancels touch/longPress on PointerCanceled and PointerCaptureLost while down', () => {
		const native = createMockNativeElement();
		const view = createMockView(native);

		const touchActions: string[] = [];
		const longPressEvents: any[] = [];

		const touchObs = new GesturesObserver(view, (args: any) => touchActions.push(args.action));
		touchObs.observe(GestureTypes.touch);

		const lpObs = new GesturesObserver(view, (args: any) => longPressEvents.push(args));
		lpObs.observe(GestureTypes.longPress);

		// Uncanceled press MUST fire longPress after 500ms (proves timer is active, not vacuous).
		native.fire('PointerPressed', pointerEvent(1, 10, 10, 1_000_000));
		vi.advanceTimersByTime(500);
		expect(longPressEvents.length).toBe(1);
		native.fire('PointerReleased', pointerEvent(1, 10, 10, 1_600_000));
		expect(touchActions).toEqual(['down', 'up']);

		// Press + PointerCanceled clears down state, emits cancel, and prevents longPress.
		native.fire('PointerPressed', pointerEvent(2, 10, 10, 2_000_000));
		native.fire('PointerCanceled', pointerEvent(2, 10, 10, 2_100_000));
		vi.advanceTimersByTime(600);
		expect(longPressEvents.length).toBe(1);
		expect(touchActions).toEqual(['down', 'up', 'down', 'cancel']);

		// Press + PointerCaptureLost while down emits cancel and suppresses longPress.
		native.fire('PointerPressed', pointerEvent(3, 15, 15, 3_000_000));
		native.fire('PointerCaptureLost', pointerEvent(3, 15, 15, 3_050_000));
		vi.advanceTimersByTime(600);
		expect(longPressEvents.length).toBe(1);
		expect(touchActions).toEqual(['down', 'up', 'down', 'cancel', 'down', 'cancel']);

		// Normal click: PointerReleased followed by PointerCaptureLost does NOT emit spurious cancel.
		native.fire('PointerPressed', pointerEvent(4, 20, 20, 4_000_000));
		native.fire('PointerReleased', pointerEvent(4, 20, 20, 4_050_000));
		native.fire('PointerCaptureLost', pointerEvent(4, 20, 20, 4_055_000));
		expect(touchActions).toEqual(['down', 'up', 'down', 'cancel', 'down', 'cancel', 'down', 'up']);

		touchObs.disconnect();
		lpObs.disconnect();
	});

	it('preserves :hover across normal clicks (PointerCaptureLost), clears :hover on actual PointerCanceled, and ref-counts hover across multiple observers', () => {
		const native = createMockNativeElement();
		const view = createMockView(native);

		const obs1 = new GesturesObserver(view, () => {});
		obs1.observe(GestureTypes.tap);
		const obs2 = new GesturesObserver(view, () => {});
		obs2.observe(GestureTypes.touch);

		// Hover enters.
		native.fire('PointerEntered', pointerEvent(1, 10, 10, 1_000_000));
		expect(isHovered(view)).toBe(true);
		expect(view._visualStates.has('hover')).toBe(true);

		// Normal click -> PointerReleased -> PointerCaptureLost MUST keep :hover active!
		native.fire('PointerPressed', pointerEvent(1, 10, 10, 1_010_000));
		native.fire('PointerReleased', pointerEvent(1, 10, 10, 1_050_000));
		native.fire('PointerCaptureLost', pointerEvent(1, 10, 10, 1_055_000));
		expect(isHovered(view)).toBe(true);

		// Disconnecting one of two observers must NOT emit spurious mouseLeave or clear hover.
		obs2.disconnect();
		expect(isHovered(view)).toBe(true);
		expect(view._events.filter((e: string) => e === 'mouseLeave').length).toBe(0);

		// True PointerCanceled while down DOES clear hover.
		native.fire('PointerPressed', pointerEvent(2, 10, 10, 2_000_000));
		native.fire('PointerCanceled', pointerEvent(2, 10, 10, 2_050_000));
		expect(isHovered(view)).toBe(false);

		// Re-enter hover, then disconnect final observer -> detaches and clears hover.
		native.fire('PointerEntered', pointerEvent(3, 10, 10, 3_000_000));
		expect(isHovered(view)).toBe(true);
		obs1.disconnect();
		expect(isHovered(view)).toBe(false);
		expect(native._handlers.get('PointerEntered')?.size ?? 0).toBe(0);
	});

	it('fires single tap after 300ms, cancels tap on doubleTap for both combined and separate observers, and resets on cancel / 300ms boundary', () => {
		// Case A: combined GestureTypes.tap | GestureTypes.doubleTap observer
		const nativeA = createMockNativeElement();
		const viewA = createMockView(nativeA);
		const firedA: string[] = [];
		const combined = new GesturesObserver(viewA, (args: any) => firedA.push(args.eventName));
		combined.observe(GestureTypes.tap | GestureTypes.doubleTap);

		// Single tap MUST fire after 300ms (proves timer actually runs).
		nativeA.fire('PointerPressed', pointerEvent(1, 5, 5, 1_000_000));
		nativeA.fire('PointerReleased', pointerEvent(1, 5, 5, 1_040_000));
		expect(firedA).toEqual([]);
		vi.advanceTimersByTime(300);
		expect(firedA).toEqual(['tap']);

		// Double-tap within 100ms fires ONLY doubleTap (never tap + doubleTap).
		vi.advanceTimersByTime(500);
		nativeA.fire('PointerPressed', pointerEvent(2, 5, 5, 2_000_000));
		nativeA.fire('PointerReleased', pointerEvent(2, 5, 5, 2_030_000));
		vi.advanceTimersByTime(100);
		nativeA.fire('PointerPressed', pointerEvent(3, 5, 5, 2_130_000));
		nativeA.fire('PointerReleased', pointerEvent(3, 5, 5, 2_160_000));
		vi.advanceTimersByTime(400);
		expect(firedA).toEqual(['tap', 'doubleTap']);

		// tap -> cancel -> tap must NOT fire doubleTap.
		nativeA.fire('PointerPressed', pointerEvent(4, 5, 5, 3_000_000));
		nativeA.fire('PointerReleased', pointerEvent(4, 5, 5, 3_030_000));
		vi.advanceTimersByTime(50);
		nativeA.fire('PointerCanceled', pointerEvent(4, 5, 5, 3_080_000));
		vi.advanceTimersByTime(50);
		nativeA.fire('PointerPressed', pointerEvent(5, 5, 5, 3_130_000));
		nativeA.fire('PointerReleased', pointerEvent(5, 5, 5, 3_160_000));
		vi.advanceTimersByTime(350);
		expect(firedA).toEqual(['tap', 'doubleTap', 'tap']);

		combined.disconnect();

		// Case B: separate tap + doubleTap observers (registered doubleTap first, tap second)
		const nativeB = createMockNativeElement();
		const viewB = createMockView(nativeB);
		const firedB: string[] = [];
		const dblObs = new GesturesObserver(viewB, (args: any) => firedB.push(args.eventName));
		const tapObs = new GesturesObserver(viewB, (args: any) => firedB.push(args.eventName));
		viewB._registerObserver(GestureTypes.doubleTap, dblObs);
		viewB._registerObserver(GestureTypes.tap, tapObs);
		dblObs.observe(GestureTypes.doubleTap);
		tapObs.observe(GestureTypes.tap);

		// First tap release (shared event) -> neither fires immediately; single tap fires at 300ms.
		nativeB.fire('PointerPressed', pointerEvent(1, 5, 5, 1_000_000));
		nativeB.fire('PointerReleased', pointerEvent(1, 5, 5, 1_040_000));
		expect(firedB).toEqual([]);
		vi.advanceTimersByTime(300);
		expect(firedB).toEqual(['tap']);

		// Two taps separated by exact 300ms boundary -> two single taps, NOT doubleTap.
		nativeB.fire('PointerPressed', pointerEvent(2, 5, 5, 2_000_000));
		nativeB.fire('PointerReleased', pointerEvent(2, 5, 5, 2_040_000));
		vi.advanceTimersByTime(300);
		nativeB.fire('PointerPressed', pointerEvent(3, 5, 5, 2_340_000));
		nativeB.fire('PointerReleased', pointerEvent(3, 5, 5, 2_380_000));
		vi.advanceTimersByTime(300);
		expect(firedB).toEqual(['tap', 'tap', 'tap']);

		// Fast double-tap (120ms apart) -> ONLY doubleTap fires.
		nativeB.fire('PointerPressed', pointerEvent(4, 5, 5, 3_000_000));
		nativeB.fire('PointerReleased', pointerEvent(4, 5, 5, 3_030_000));
		vi.advanceTimersByTime(120);
		nativeB.fire('PointerPressed', pointerEvent(5, 5, 5, 3_150_000));
		nativeB.fire('PointerReleased', pointerEvent(5, 5, 5, 3_180_000));
		vi.advanceTimersByTime(400);
		expect(firedB).toEqual(['tap', 'tap', 'tap', 'doubleTap']);

		dblObs.disconnect();
		tapObs.disconnect();
	});

	it('does not clobber unrelated direct Pointer* properties on unloaded -> disconnect, and rolls back partial AddHandler failure', () => {
		const native = createMockNativeElement();
		const view = createMockView(native);
		const externalHandler = vi.fn();
		native.PointerPressed = externalHandler;

		const obs = new GesturesObserver(view, () => {});
		obs.observe(GestureTypes.tap);
		view.emitLifecycle('unloaded');
		obs.disconnect();
		expect(native.PointerPressed).toBe(externalHandler);

		// Partial AddHandler failure on PointerReleased rolls back PointerPressed before falling back to properties.
		const flakyNative = createMockNativeElement({ throwOnAddHandlerEvent: 'PointerReleased' });
		const flakyView = createMockView(flakyNative);
		const fired: string[] = [];
		const flakyObs = new GesturesObserver(flakyView, (args: any) => fired.push(args.eventName));
		flakyObs.observe(GestureTypes.tap);

		expect(flakyNative._handlers.get('PointerPressed')?.size ?? 0).toBe(0);
		flakyNative.fire('PointerPressed', pointerEvent(1, 5, 5, 1_000_000));
		flakyNative.fire('PointerReleased', pointerEvent(1, 5, 5, 1_020_000));
		expect(fired).toEqual(['tap']);

		flakyObs.disconnect();
		expect(flakyNative.PointerPressed).toBeNull();
	});
});
