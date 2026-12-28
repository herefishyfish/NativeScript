import { onXamlRootSizeChanged } from '../../../application/window-helper.windows';

const _overlayStack: symbol[] = [];

function removeAccelerator(collection: any, accel: any): void {
	if (!collection) {
		return;
	}
	try {
		if (typeof collection.IndexOf === 'function' && typeof collection.RemoveAt === 'function') {
			const res = collection.IndexOf(accel);
			if (typeof res === 'number' && res >= 0) {
				collection.RemoveAt(res);
				return;
			}
			if (res && typeof res === 'object' && res.returnValue && typeof res.index === 'number') {
				collection.RemoveAt(res.index);
				return;
			}
		}
	} catch (_e) {}
	try {
		const size = typeof collection.Size === 'number' ? collection.Size : 0;
		if (size > 0 && typeof collection.GetAt === 'function' && typeof collection.RemoveAt === 'function') {
			for (let i = size - 1; i >= 0; i--) {
				if (collection.GetAt(i) === accel) {
					collection.RemoveAt(i);
					return;
				}
			}
		}
	} catch (_e) {}
}

/**
 * Binds a WinUI KeyDown handler via AddHandler(handledEventsToo=true), falling back to direct
 * property assignment inside catch when AddHandler throws or KeyDownEvent is unavailable.
 */
export function bindKeyDown(target: any, handler: (sender: any, args: any) => void): () => void {
	if (!target) {
		return () => {};
	}
	let delegate: any = null;
	let usingAddHandler = false;
	let disposed = false;

	try {
		delegate = NSWinRT.asDelegate('Microsoft.UI.Xaml.Input.KeyEventHandler', handler);
	} catch (_e) {
		return () => {};
	}

	const keyDownEvent = (Microsoft.UI.Xaml.UIElement as any)?.KeyDownEvent;
	if (keyDownEvent && typeof target.AddHandler === 'function') {
		try {
			target.AddHandler(keyDownEvent, delegate, true);
			usingAddHandler = true;
		} catch (_e) {
			try {
				target.KeyDown = delegate;
				usingAddHandler = false;
			} catch (_e2) {
				delegate = null;
			}
		}
	} else {
		try {
			target.KeyDown = delegate;
			usingAddHandler = false;
		} catch (_e) {
			delegate = null;
		}
	}

	return () => {
		if (disposed) {
			return;
		}
		disposed = true;
		if (!delegate) {
			return;
		}
		try {
			const ev = (Microsoft.UI.Xaml.UIElement as any)?.KeyDownEvent;
			if (usingAddHandler && ev && typeof target.RemoveHandler === 'function') {
				target.RemoveHandler(ev, delegate);
			} else if (!usingAddHandler) {
				target.KeyDown = null;
			}
		} catch (_e) {}
		delegate = null;
		usingAddHandler = false;
	};
}

/**
 * Registers a single WinUI KeyboardAccelerator on target and returns an idempotent disposer.
 */
export function bindKeyboardAccelerator(target: any, key: number, modifiers: number, handler: (sender: any, args: any) => void): () => void {
	const accels = target?.KeyboardAccelerators;
	const KeyboardAcceleratorCtor = (Microsoft.UI.Xaml.Input as any)?.KeyboardAccelerator;
	if (!accels || typeof KeyboardAcceleratorCtor !== 'function') {
		return () => {};
	}

	let accel: any = null;
	let delegate: any = null;
	let disposed = false;

	try {
		accel = new KeyboardAcceleratorCtor();
		accel.Key = key;
		accel.Modifiers = modifiers;
		delegate = NSWinRT.asDelegate(
			'Windows.Foundation.TypedEventHandler`2<Microsoft.UI.Xaml.Input.KeyboardAccelerator,Microsoft.UI.Xaml.Input.KeyboardAcceleratorInvokedEventArgs>',
			handler
		);
		accel.Invoked = delegate;
		accels.Append(accel);
	} catch (_e) {
		if (accel) {
			try { accel.Invoked = null; } catch (_e2) {}
		}
		accel = null;
		delegate = null;
		return () => {};
	}

	return () => {
		if (disposed) {
			return;
		}
		disposed = true;
		if (accel) {
			try { accel.Invoked = null; } catch (_e) {}
			removeAccelerator(accels, accel);
			accel = null;
		}
		delegate = null;
	};
}

export interface OverlayBehaviorOptions {
	xamlRoot?: any;
	onResize?: (size: { Width: number; Height: number }) => void;
	onEscape?: () => void;
}

/**
 * Attaches host-resize tracking and topmost-only Escape dismissal to a WinUI Popup overlay.
 * Even non-cancelable overlays (no onEscape) push onto the overlay stack so pressing Escape
 * cannot dismiss an underlying modal behind a non-cancelable top dialog.
 */
export function attachOverlayBehaviors(overlay: any, options: OverlayBehaviorOptions): () => void {
	const token = Symbol('ns-overlay');
	_overlayStack.push(token);

	const isTopOverlay = () => _overlayStack.length > 0 && _overlayStack[_overlayStack.length - 1] === token;

	const disposers: Array<() => void> = [];

	if (options.xamlRoot && options.onResize) {
		disposers.push(onXamlRootSizeChanged(options.xamlRoot, options.onResize));
	}

	if (overlay && options.onEscape) {
		const onEscape = options.onEscape;
		disposers.push(
			bindKeyDown(overlay, (_s, e) => {
				if (e?.Handled === true || e?.Key !== 27 || !isTopOverlay()) {
					return;
				}
				try { e.Handled = true; } catch (_e) {}
				onEscape();
			})
		);
		disposers.push(
			bindKeyboardAccelerator(overlay, 27, 0, (_s, e) => {
				if (e?.Handled === true || !isTopOverlay()) {
					return;
				}
				try { e.Handled = true; } catch (_e) {}
				onEscape();
			})
		);
	}

	let disposed = false;
	return () => {
		if (disposed) {
			return;
		}
		disposed = true;
		const idx = _overlayStack.lastIndexOf(token);
		if (idx >= 0) {
			_overlayStack.splice(idx, 1);
		}
		for (const dispose of disposers) {
			try { dispose(); } catch (_e) {}
		}
		disposers.length = 0;
	};
}
