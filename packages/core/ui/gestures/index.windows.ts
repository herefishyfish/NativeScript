export * from './gestures-common';
export * from './gestures-types';
export * from './touch-manager';

import { GesturesObserverBase, GestureTypes, GestureEvents, GestureStateTypes, toString } from './gestures-common';
import type { View } from '../core/view';
import * as timer from '../../timer';

// Per-view hover tracking to enable CSS :hover pseudo-class.
const _hoverViews = new WeakSet<View>();

interface HoverEntry {
	refCount: number;
	usingAddHandler: boolean;
	enterDelegate: any;
	leaveDelegate: any;
	canceledAdded: boolean;
}
const _hoverEntries = new WeakMap<object, HoverEntry>();

// Shared per-target double-tap state so separate tap and doubleTap observers stay synchronized
// regardless of observer registration order.
interface TargetTapState {
	lastUpTime: number;
	lastEvent: any;
	lastEventWasDoubleTap: boolean;
}
const _tapStateByTarget = new WeakMap<View, TargetTapState>();

function _getTapState(target: View): TargetTapState {
	let state = _tapStateByTarget.get(target);
	if (!state) {
		state = { lastUpTime: 0, lastEvent: null, lastEventWasDoubleTap: false };
		_tapStateByTarget.set(target, state);
	}
	return state;
}

function _resetTapState(target: View | null | undefined): void {
	if (!target) return;
	const state = _tapStateByTarget.get(target);
	if (state) {
		state.lastUpTime = 0;
		state.lastEvent = null;
		state.lastEventWasDoubleTap = false;
	}
}

type RoutedEvents = {
	pressed: any;
	moved: any;
	released: any;
	canceled: any;
	captureLost: any;
	rightTapped: any;
	entered: any;
	exited: any;
};
let _routedEvents: RoutedEvents | null | undefined;

// The routed events are class statics, read once so adding and removing a handler pass the same ones.
// Removal used to read them from the element instance, which the attach path only fell back to.
function routedEvents(): RoutedEvents | null {
	if (_routedEvents === undefined) {
		try {
			const UIElement = Microsoft.UI.Xaml.UIElement as any;
			const core = {
				pressed: UIElement.PointerPressedEvent,
				moved: UIElement.PointerMovedEvent,
				released: UIElement.PointerReleasedEvent,
				rightTapped: UIElement.RightTappedEvent,
				entered: UIElement.PointerEnteredEvent,
				exited: UIElement.PointerExitedEvent,
			};
			_routedEvents = Object.values(core).every(Boolean)
				? {
						...core,
						canceled: UIElement.PointerCanceledEvent ?? null,
						captureLost: UIElement.PointerCaptureLostEvent ?? null,
					}
				: null;
		} catch (_e) {
			_routedEvents = null;
		}
	}
	return _routedEvents;
}

function _clearHoverState(view: View): void {
	if (!_hoverViews.has(view)) return;
	_hoverViews.delete(view);
	try { (view as any)._removeVisualState?.('hover'); } catch (_e) { }
	try { (view as any).notify?.({ eventName: 'mouseLeave', object: view }); } catch (_e) { }
}

function _attachHoverHandlers(view: View): boolean {
	const native = (view as any).nativeViewProtected as any;
	if (!native) return false;

	const existing = _hoverEntries.get(native);
	if (existing) {
		existing.refCount += 1;
		return true;
	}

	const onEnter = () => {
		if (_hoverViews.has(view)) return;
		_hoverViews.add(view);
		try { (view as any)._addVisualState?.('hover'); } catch (_e) { }
		try { (view as any).notify?.({ eventName: 'mouseEnter', object: view }); } catch (_e) { }
	};
	const onLeave = () => {
		_clearHoverState(view);
	};

	const enterDelegate = _wrapPointerHandler(onEnter);
	const leaveDelegate = _wrapPointerHandler(onLeave);

	let usingAddHandler = false;
	let canceledAdded = false;
	try {
		const events = routedEvents();
		if (!events) throw new Error('RoutedEvent statics unavailable');
		native.AddHandler(events.entered, enterDelegate, true);
		try {
			native.AddHandler(events.exited, leaveDelegate, true);
		} catch (err) {
			try { native.RemoveHandler(events.entered, enterDelegate); } catch (_e) { }
			throw err;
		}
		usingAddHandler = true;
		// Clear hover on PointerCanceled (e.g. touch/OS cancel), but NOT on PointerCaptureLost
		// which fires after every normal PointerReleased click while the cursor is still over the view.
		if (events.canceled) {
			try {
				native.AddHandler(events.canceled, leaveDelegate, true);
				canceledAdded = true;
			} catch (_e) { }
		}
	} catch (_e) {
		try {
			_assignPointerHandler(native, 'PointerEntered', enterDelegate);
			_assignPointerHandler(native, 'PointerExited', leaveDelegate);
		} catch (_e2) { }
	}

	_hoverEntries.set(native, {
		refCount: 1,
		usingAddHandler,
		enterDelegate,
		leaveDelegate,
		canceledAdded,
	});
	return true;
}

function _detachHoverHandlers(view: View): void {
	const native = (view as any).nativeViewProtected as any;
	if (!native) return;

	const entry = _hoverEntries.get(native);
	if (!entry) return;

	entry.refCount -= 1;
	if (entry.refCount > 0) {
		return;
	}
	_hoverEntries.delete(native);

	const events = routedEvents();
	if (entry.usingAddHandler && events) {
		try {
			if (entry.enterDelegate) native.RemoveHandler(events.entered, entry.enterDelegate);
			if (entry.leaveDelegate) {
				native.RemoveHandler(events.exited, entry.leaveDelegate);
				if (entry.canceledAdded && events.canceled) {
					native.RemoveHandler(events.canceled, entry.leaveDelegate);
				}
			}
		} catch (_e) { }
	} else {
		try {
			native.PointerEntered = null as never;
			native.PointerExited = null as never;
		} catch (_e) { }
	}

	_clearHoverState(view);
}

/** Returns true if the view is currently in a hover state (mouse over). */
export function isHovered(view: View): boolean {
	return _hoverViews.has(view);
}

const DOUBLE_TAP_TIMEOUT = 300;
const LONG_PRESS_TIMEOUT = 500;
const TAP_SLOP = 20; // pixels

function _wrapPointerHandler(fn: (s: any, e: any) => void): any {
	return NSWinRT.asDelegate('Microsoft.UI.Xaml.Input.PointerEventHandler', fn);
}

function _wrapRightTappedHandler(fn: (s: any, e: any) => void): any {
	return NSWinRT.asDelegate('Microsoft.UI.Xaml.Input.RightTappedEventHandler', fn);
}

function _assignPointerHandler(native: any, prop: string, del: any): void {
	native[prop] = del as never;
}

function _assignRightTappedHandler(native: any, del: any): void {
	native.RightTapped = del as never;
}

function _executeCallback(observer: GesturesObserver, args: any) {
	if (observer && observer.callback) {
		observer.callback.call(observer.context, args);
	}
}

class WindowsPointer {
	public id: number;
	private event: any;
	private relativeTo: any;
	constructor(id: number, event: any, relativeTo?: any) {
		this.id = id;
		this.event = event;
		this.relativeTo = relativeTo;
	}
	getX(): number {
		return extractPoint(this.event, this.relativeTo).x;
	}
	getY(): number {
		return extractPoint(this.event, this.relativeTo).y;
	}
}

// PointerRoutedEventArgs.GetCurrentPoint(relativeTo) → PointerPoint whose .Position (a Point in DIPs)
// is relative to `relativeTo` (the native view), matching iOS/Android view-relative getX/getY.
function extractPoint(e: any, relativeTo?: any): { x: number; y: number } {
	try {
		if (e?.GetCurrentPoint) {
			const pt = e.GetCurrentPoint(relativeTo ?? null);
			const pos = pt?.Position ?? pt?.position;
			const x = pos?.X ?? pos?.x;
			const y = pos?.Y ?? pos?.y;
			if (typeof x === 'number' && typeof y === 'number') {
				return { x, y };
			}
		}
	} catch (_e) { }

	return { x: 0, y: 0 };
}

// PointerRoutedEventArgs.Pointer.PointerId identifies the contact across down/move/up.
function extractPointerId(e: any): number {
	try {
		const pointer = e?.Pointer;
		const id = pointer?.PointerId ?? pointer?.pointerId;
		if (typeof id === 'number') {
			return id;
		}
	} catch (_e) { }
	return 0;
}

export class GesturesObserver extends GesturesObserverBase {
	private _onTargetLoaded: (() => void) | null = null;
	private _onTargetUnloaded: (() => void) | null = null;

	private _pointerPressedHandler: any;
	private _pointerMovedHandler: any;
	private _pointerReleasedHandler: any;
	private _pointerCanceledHandler: any;
	private _pointerCaptureLostHandler: any;
	private _rightTappedHandler: any;

	private _pointerPressedDelegate: any;
	private _pointerMovedDelegate: any;
	private _pointerReleasedDelegate: any;
	private _pointerCanceledDelegate: any;
	private _pointerCaptureLostDelegate: any;
	private _rightTappedDelegate: any;

	private _attachedMode: 'addHandler' | 'property' | null = null;
	private _registeredAddHandlers: Array<{ event: any; delegate: any }> = [];
	private _hasHoverRef = false;

	private _pointerDownMap: Map<number, { x: number; y: number; t: number; nativeTs: number | null }> = new Map();
	private _tapTimeoutId: any;
	private _longPressTimeouts: Map<number, any> = new Map();

	public observe(type: GestureTypes) {
		this.type = type;

		if (!this.target) {
			return;
		}

		this._onTargetLoaded = () => this._attach(this.target, type);
		this._onTargetUnloaded = () => this._detach();

		this.target.on('loaded', this._onTargetLoaded);
		this.target.on('unloaded', this._onTargetUnloaded);

		if (this.target.isLoaded) {
			this._attach(this.target, type);
		}
	}

	public disconnect() {
		this._detach();
		this._pointerPressedHandler = null;
		this._pointerMovedHandler = null;
		this._pointerReleasedHandler = null;
		this._pointerCanceledHandler = null;
		this._pointerCaptureLostHandler = null;
		this._rightTappedHandler = null;
		this._pointerPressedDelegate = null;
		this._pointerMovedDelegate = null;
		this._pointerReleasedDelegate = null;
		this._pointerCanceledDelegate = null;
		this._pointerCaptureLostDelegate = null;
		this._rightTappedDelegate = null;

		if (this.target) {
			if (this._onTargetLoaded) {
				this.target.off('loaded', this._onTargetLoaded);
			}
			if (this._onTargetUnloaded) {
				this.target.off('unloaded', this._onTargetUnloaded);
			}

			this._onTargetLoaded = null;
			this._onTargetUnloaded = null;
		}

		super.disconnect();
	}

	private _detach() {
		try {
			const native = (this.target && (this.target as any).nativeViewProtected) as any;
			if (native) {
				if (this._attachedMode === 'addHandler') {
					for (const { event, delegate } of this._registeredAddHandlers) {
						try {
							native.RemoveHandler(event, delegate);
						} catch (_e) { }
					}
				} else if (this._attachedMode === 'property') {
					native.PointerPressed = null as never;
					if (this._pointerMovedDelegate) native.PointerMoved = null as never;
					native.PointerReleased = null as never;
					native.PointerCanceled = null as never;
					native.PointerCaptureLost = null as never;
					if (this._rightTappedDelegate) native.RightTapped = null as never;
				}
			}
		} catch (_e) { }

		this._registeredAddHandlers.length = 0;
		this._attachedMode = null;

		if (this._hasHoverRef && this.target) {
			this._hasHoverRef = false;
			_detachHoverHandlers(this.target);
		}

		this._pointerDownMap.clear();
		this._longPressTimeouts.forEach((id) => timer.clearTimeout(id));
		this._longPressTimeouts.clear();
		if (this._tapTimeoutId) {
			timer.clearTimeout(this._tapTimeoutId);
			this._tapTimeoutId = null;
		}
	}

	private _attach(target: View, type: GestureTypes) {
		this._detach();

		const native = (target as any).nativeViewProtected as any;
		if (!native) {
			return;
		}

		// Kept across load/unload: a view re-attaches each time it is shown again.
		if (!this._pointerPressedDelegate) {
			this._pointerPressedHandler = (s: any, e: any) => this._onPointerPressed(e || s);
			this._pointerReleasedHandler = (s: any, e: any) => this._onPointerReleased(e || s);
			this._pointerCanceledHandler = (s: any, e: any) => this._onPointerCanceled(e || s, true);
			this._pointerCaptureLostHandler = (s: any, e: any) => this._onPointerCanceled(e || s, false);
			this._pointerPressedDelegate = _wrapPointerHandler(this._pointerPressedHandler);
			this._pointerReleasedDelegate = _wrapPointerHandler(this._pointerReleasedHandler);
			this._pointerCanceledDelegate = _wrapPointerHandler(this._pointerCanceledHandler);
			this._pointerCaptureLostDelegate = _wrapPointerHandler(this._pointerCaptureLostHandler);
		}
		// Only touch observers report moves; for the others every mouse move would still call into JS.
		const wantsMoves = (type & GestureTypes.touch) !== 0;
		if (wantsMoves && !this._pointerMovedDelegate) {
			this._pointerMovedHandler = (s: any, e: any) => this._onPointerMoved(e || s);
			this._pointerMovedDelegate = _wrapPointerHandler(this._pointerMovedHandler);
		}

		// Use AddHandler with handledEventsToo=true so events fire even when Button (and other
		// controls) mark pointer events as handled internally. Roll back on partial failure so we
		// never double-register core handlers in the property fallback.
		const added: Array<{ event: any; delegate: any }> = [];
		const addTracked = (event: any, delegate: any) => {
			native.AddHandler(event, delegate, true);
			added.push({ event, delegate });
		};

		try {
			const events = routedEvents();
			if (!events) throw new Error('RoutedEvent statics unavailable');
			addTracked(events.pressed, this._pointerPressedDelegate);
			if (wantsMoves) addTracked(events.moved, this._pointerMovedDelegate);
			addTracked(events.released, this._pointerReleasedDelegate);
			this._attachedMode = 'addHandler';
			if (events.canceled) {
				try { addTracked(events.canceled, this._pointerCanceledDelegate); } catch (_e) { }
			}
			if (events.captureLost) {
				try { addTracked(events.captureLost, this._pointerCaptureLostDelegate); } catch (_e) { }
			}
			this._registeredAddHandlers = added;
		} catch (_e) {
			for (const { event, delegate } of added) {
				try { native.RemoveHandler(event, delegate); } catch (_e2) { }
			}
			// Fallback: plain property assignment (only one handler per event, can be overwritten).
			_assignPointerHandler(native, 'PointerPressed', this._pointerPressedDelegate);
			if (wantsMoves) _assignPointerHandler(native, 'PointerMoved', this._pointerMovedDelegate);
			_assignPointerHandler(native, 'PointerReleased', this._pointerReleasedDelegate);
			_assignPointerHandler(native, 'PointerCanceled', this._pointerCanceledDelegate);
			_assignPointerHandler(native, 'PointerCaptureLost', this._pointerCaptureLostDelegate);
			this._attachedMode = 'property';
		}

		if (native.Background === null) {
			native.Background = new Microsoft.UI.Xaml.Media.SolidColorBrush({ A: 0, R: 0, G: 0, B: 0 } as any);
		}

		// RightTapped (mouse right-click) fires longPress for mouse/touchpad users.
		if ((type & GestureTypes.longPress) !== 0) {
			if (!this._rightTappedDelegate) {
				this._rightTappedHandler = (s: any, e: any) => this._onRightTapped(e || s);
				this._rightTappedDelegate = _wrapRightTappedHandler(this._rightTappedHandler);
			}
			try {
				const events = routedEvents();
				if (this._attachedMode === 'addHandler' && events?.rightTapped) {
					native.AddHandler(events.rightTapped, this._rightTappedDelegate, true);
					this._registeredAddHandlers.push({ event: events.rightTapped, delegate: this._rightTappedDelegate });
				} else {
					_assignRightTappedHandler(native, this._rightTappedDelegate);
				}
			} catch (_e) { }
		}

		// Always attach ref-counted hover handlers for CSS :hover and mouseEnter/mouseLeave events.
		this._hasHoverRef = _attachHoverHandlers(target);

		target.notify({
			eventName: GestureEvents.gestureAttached,
			object: target,
			type: type,
			view: target,
			windows: native,
		});
	}

	public androidOnTouchEvent(_motionEvent: any): void { }

	private _clearLongPress(id: number): void {
		const lp = this._longPressTimeouts.get(id);
		if (lp) {
			timer.clearTimeout(lp);
			this._longPressTimeouts.delete(id);
		}
	}

	private _emitTouch(action: 'down' | 'move' | 'up' | 'cancel', id: number, e: any, pt: { x: number; y: number }, relativeTo: any): void {
		if ((this.type & GestureTypes.touch) === 0) {
			return;
		}
		const args: any = {
			type: GestureTypes.touch,
			view: this.target,
			windows: e,
			object: this.target,
			eventName: toString(GestureTypes.touch),
			action,
			getPointerCount: () => 1,
			getActivePointers: () => [new WindowsPointer(id, e, relativeTo)],
			getAllPointers: () => [new WindowsPointer(id, e, relativeTo)],
			getX: () => pt.x,
			getY: () => pt.y,
		};
		_executeCallback(this, args);
	}

	private _emitTap(type: GestureTypes.tap | GestureTypes.doubleTap, e: any, pt: { x: number; y: number }): void {
		const args = {
			type,
			view: this.target,
			windows: e,
			object: this.target,
			eventName: toString(type),
			getPointerCount: () => 1,
			getX: () => pt.x ?? 0,
			getY: () => pt.y ?? 0,
		};
		_executeCallback(this, args);
	}

	private _handleTapRelease(e: any, pt: { x: number; y: number }): void {
		const wantsTap = (this.type & GestureTypes.tap) !== 0;
		const wantsDoubleTap = (this.type & GestureTypes.doubleTap) !== 0;
		if (!wantsTap && !wantsDoubleTap) {
			return;
		}

		const target = this.target;
		const hasDoubleTap =
			wantsDoubleTap ||
			Boolean(target?.getGestureObservers && target.getGestureObservers(GestureTypes.doubleTap)?.length);

		if (!hasDoubleTap) {
			if (wantsTap) {
				this._emitTap(GestureTypes.tap, e, pt);
			}
			return;
		}

		const tapState = _getTapState(target);
		let isDoubleTap: boolean;
		if (e != null && tapState.lastEvent === e) {
			isDoubleTap = tapState.lastEventWasDoubleTap;
		} else {
			const nowUp = Date.now();
			isDoubleTap = tapState.lastUpTime > 0 && nowUp - tapState.lastUpTime < DOUBLE_TAP_TIMEOUT;
			tapState.lastEvent = e;
			tapState.lastEventWasDoubleTap = isDoubleTap;
			tapState.lastUpTime = isDoubleTap ? 0 : nowUp;
		}

		if (isDoubleTap) {
			if (this._tapTimeoutId) {
				timer.clearTimeout(this._tapTimeoutId);
				this._tapTimeoutId = null;
			}
			if (wantsDoubleTap) {
				this._emitTap(GestureTypes.doubleTap, e, pt);
			}
			return;
		}

		if (wantsTap) {
			if (this._tapTimeoutId) {
				timer.clearTimeout(this._tapTimeoutId);
			}
			this._tapTimeoutId = timer.setTimeout(() => {
				this._tapTimeoutId = null;
				_resetTapState(this.target);
				this._emitTap(GestureTypes.tap, e, pt);
			}, DOUBLE_TAP_TIMEOUT);
		}
	}

	private _onPointerPressed(e: any) {
		try {
			const relativeTo = (this.target as any)?.nativeViewProtected ?? null;
			const id = extractPointerId(e);
			const pt = extractPoint(e, relativeTo);
			// Capture WinRT hardware timestamp (µs since device boot) alongside JS time.
			// If V8 is busy when PointerReleased arrives, Date.now() will be inflated by the
			// scheduling delay: the WinRT timestamp is immune to this and gives the real gesture duration.
			const nativeTs: number | null = typeof e?.Timestamp === 'number' ? e.Timestamp : null;
			this._pointerDownMap.set(id, { x: pt.x, y: pt.y, t: Date.now(), nativeTs });

			if ((this.type & GestureTypes.longPress) !== 0) {
				this._clearLongPress(id);
				const timeoutId = timer.setTimeout(() => {
					this._longPressTimeouts.delete(id);
					const args = {
						type: GestureTypes.longPress,
						view: this.target,
						windows: e,
						object: this.target,
						eventName: toString(GestureTypes.longPress),
						state: GestureStateTypes.began,
					};
					_executeCallback(this, args);
				}, LONG_PRESS_TIMEOUT);
				this._longPressTimeouts.set(id, timeoutId);
			}

			this._emitTouch('down', id, e, pt, relativeTo);
		} catch (_e) { }
	}

	private _onPointerMoved(e: any) {
		try {
			if (!e?.Pointer?.IsInContact) {
				return;
			}
			const relativeTo = (this.target as any)?.nativeViewProtected ?? null;
			const id = extractPointerId(e);
			const pt = extractPoint(e, relativeTo);
			this._emitTouch('move', id, e, pt, relativeTo);
		} catch (_e) { }
	}

	private _onPointerReleased(e: any) {
		try {
			const relativeTo = (this.target as any)?.nativeViewProtected ?? null;
			const id = extractPointerId(e);
			const pt = extractPoint(e, relativeTo);
			const start = this._pointerDownMap.get(id);
			const now = Date.now();
			// Use WinRT hardware timestamps when available so the tap-duration check reflects the actual
			// gesture time, not V8 scheduling latency.
			const upNativeTs: number | null = typeof e?.Timestamp === 'number' ? e.Timestamp : null;
			const dt = (upNativeTs !== null && start?.nativeTs !== null && start?.nativeTs !== undefined)
				? (upNativeTs - start.nativeTs) / 1000 // µs → ms, V8-latency-free
				: now - (start?.t ?? now);

			this._clearLongPress(id);
			this._emitTouch('up', id, e, pt, relativeTo);

			if (start) {
				const dx = pt.x - start.x;
				const dy = pt.y - start.y;
				const dist = Math.sqrt(dx * dx + dy * dy);
				if (dt < DOUBLE_TAP_TIMEOUT && dist < TAP_SLOP) {
					this._handleTapRelease(e, pt);
				}
			}

			this._pointerDownMap.delete(id);
		} catch (_e) { }
	}

	private _onPointerCanceled(e: any, isActualCancel: boolean) {
		try {
			const relativeTo = (this.target as any)?.nativeViewProtected ?? null;
			const id = extractPointerId(e);
			const wasDown = this._pointerDownMap.delete(id);

			this._clearLongPress(id);

			// Cancel any pending single-tap / double-tap sequence on actual PointerCanceled or active-down capture loss.
			if (isActualCancel || wasDown) {
				if (this._tapTimeoutId) {
					timer.clearTimeout(this._tapTimeoutId);
					this._tapTimeoutId = null;
				}
				_resetTapState(this.target);
			}

			// Only clear hover on actual PointerCanceled while down (not on normal PointerReleased -> PointerCaptureLost).
			if (wasDown && isActualCancel && this.target) {
				_clearHoverState(this.target);
			}

			if (!wasDown) {
				return;
			}

			const pt = extractPoint(e, relativeTo);
			this._emitTouch('cancel', id, e, pt, relativeTo);
		} catch (_e) { }
	}

	private _onRightTapped(e: any) {
		try {
			const relativeTo = (this.target as any)?.nativeViewProtected ?? null;
			const pt = extractPoint(e, relativeTo);
			const args: any = {
				type: GestureTypes.longPress,
				view: this.target,
				windows: e,
				object: this.target,
				eventName: toString(GestureTypes.longPress),
				state: GestureStateTypes.ended,
				getX: () => pt.x,
				getY: () => pt.y,
			};
			_executeCallback(this, args);
		} catch (_e) { }
	}
}

export function observe(target: View, type: GestureTypes, callback: (args: any) => void, context?: any): GesturesObserver {
	const observer = new GesturesObserver(target, callback, context);
	observer.observe(type);
	return observer;
}
