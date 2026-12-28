import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

vi.mock('./editable-text-base', () => import('./editable-text-base/index.windows'));

import { ScrollView } from './scroll-view/index.windows';
import { WebView } from './web-view/index.windows';
import { Frame } from './frame/index.windows';
import { TextField } from './text-field/index.windows';
import { secureProperty } from './text-field/text-field-common';
import { View } from './core/view/index.windows';
import { bindKeyDown } from './core/view/winrt-events.windows';

function createHandlerBag() {
	const handlers = new Map<string, Set<any>>();
	return {
		_handlers: handlers,
		AddHandler(ev: string, d: any) {
			let s = handlers.get(ev);
			if (!s) {
				s = new Set();
				handlers.set(ev, s);
			}
			s.add(d);
		},
		RemoveHandler(ev: string, d: any) {
			handlers.get(ev)?.delete(d);
		},
	};
}

function createCollection() {
	const items: any[] = [];
	return {
		items,
		get Size() {
			return items.length;
		},
		GetAt(i: number) {
			return items[i];
		},
		IndexOf(item: any) {
			return items.indexOf(item);
		},
		Append(item: any) {
			items.push(item);
		},
		RemoveAt(i: number) {
			items.splice(i, 1);
		},
		Clear() {
			items.length = 0;
		},
	};
}

describe('Windows native delegate & resource cleanup', () => {
	const prevGlobals = {
		Microsoft: (globalThis as any).Microsoft,
		Windows: (globalThis as any).Windows,
		NSWinRT: (globalThis as any).NSWinRT,
	};

	beforeEach(() => {
		(globalThis as any).NSWinRT = {
			asDelegate: (a: any, b?: any) => (typeof a === 'function' ? a : b),
			toPromise: (p: any) => Promise.resolve(p),
		};
		(globalThis as any).Windows = {
			System: { VirtualKey: { Enter: 13 } },
			UI: { Colors: { Transparent: { A: 0, R: 0, G: 0, B: 0 } } },
		};
		(globalThis as any).Microsoft = {
			UI: {
				Xaml: {
					HorizontalAlignment: { Left: 0, Center: 1, Right: 2, Stretch: 3 },
					VerticalAlignment: { Top: 0, Center: 1, Bottom: 2, Stretch: 3 },
					GridUnitType: { Auto: 0, Pixel: 1, Star: 2 },
					GridLengthHelper: { FromValueAndType: (v: number, t: number) => ({ v, t }) },
					UIElement: { KeyDownEvent: 'KeyDown' },
					Application: { Current: { Resources: { Lookup: () => null } } },
					Media: {
						SolidColorBrush: class SolidColorBrush {
							constructor(public color: any) {}
						},
					},
					Input: {
						KeyboardAccelerator: class KeyboardAccelerator {
							Key = 0;
							Modifiers = 0;
							Invoked: any = null;
						},
					},
					Controls: {
						Primitives: {
							Popup: class Popup {
								Child: any = null;
								IsLightDismissEnabled = false;
								IsOpen = false;
								Closed: any = null;
								XamlRoot: any = null;
							},
						},
						ScrollBarVisibility: { Disabled: 0, Auto: 1, Hidden: 2, Visible: 3 },
						ScrollMode: { Disabled: 0, Enabled: 1 },
						ScrollViewer: class ScrollViewer {
							_viewChangedSets = 0;
							private _vc: any = null;
							get ViewChanged() {
								return this._vc;
							}
							set ViewChanged(v: any) {
								this._viewChangedSets += 1;
								this._vc = v;
							}
						},
						WebView2: class WebView2 {
							NavigationStarting: any = null;
							NavigationCompleted: any = null;
							closed = false;
							_resolveCore: (() => void) | null = null;
							EnsureCoreWebView2Async() {
								return new Promise<void>((res) => {
									this._resolveCore = res;
								});
							}
							Close() {
								this.closed = true;
							}
						},
						Grid: class Grid {
							static SetRow() {}
							static SetColumn() {}
							Width = 0;
							Height = 0;
							Opacity = 1;
							HorizontalAlignment = 0;
							VerticalAlignment = 0;
							Background: any = null;
							KeyDown: any = null;
							ColumnDefinitions = createCollection();
							RowDefinitions = createCollection();
							Children = createCollection();
							KeyboardAccelerators = createCollection();
							_bag = createHandlerBag();
							get _handlers() {
								return this._bag._handlers;
							}
							AddHandler(ev: string, d: any) {
								this._bag.AddHandler(ev, d);
							}
							RemoveHandler(ev: string, d: any) {
								this._bag.RemoveHandler(ev, d);
							}
						},
						ColumnDefinition: class ColumnDefinition {},
						RowDefinition: class RowDefinition {},
						Button: class Button {
							Click: any = null;
							Content: any = null;
							ClearValue() {}
						},
						TextBlock: class TextBlock {
							Text = '';
							ClearValue() {}
						},
						StackPanel: class StackPanel {
							Children = createCollection();
						},
						Orientation: { Vertical: 0, Horizontal: 1 },
						TextBox: class TextBox {
							Text = '';
							TextChanged: any = null;
							KeyDown: any = null;
							Parent: any = null;
							Resources = {
								map: new Map<string, any>(),
								Insert(k: string, v: any) {
									this.map.set(k, v);
								},
							};
							_bag = createHandlerBag();
							get _handlers() {
								return this._bag._handlers;
							}
							AddHandler(ev: string, d: any) {
								this._bag.AddHandler(ev, d);
							}
							RemoveHandler(ev: string, d: any) {
								this._bag.RemoveHandler(ev, d);
							}
						},
						PasswordBox: class PasswordBox {
							Password = '';
							PasswordChanged: any = null;
							KeyDown: any = null;
							Parent: any = null;
							Resources = {
								map: new Map<string, any>(),
								Insert(k: string, v: any) {
									this.map.set(k, v);
								},
							};
							_bag = createHandlerBag();
							get _handlers() {
								return this._bag._handlers;
							}
							AddHandler(ev: string, d: any) {
								this._bag.AddHandler(ev, d);
							}
							RemoveHandler(ev: string, d: any) {
								this._bag.RemoveHandler(ev, d);
							}
						},
					},
				},
			},
		};
	});

	afterEach(() => {
		(globalThis as any).Microsoft = prevGlobals.Microsoft;
		(globalThis as any).Windows = prevGlobals.Windows;
		(globalThis as any).NSWinRT = prevGlobals.NSWinRT;
	});

	it('ScrollView.disposeNativeView detaches ViewChanged once and releases native reference', () => {
		const sv = new ScrollView();
		const viewer = sv.createNativeView() as any;
		sv.nativeViewProtected = viewer;
		sv.initNativeView();
		(sv as any).attachNative();
		expect(viewer.ViewChanged).toBeTypeOf('function');
		const setsBeforeDispose = viewer._viewChangedSets;

		sv.disposeNativeView();
		expect(viewer.ViewChanged).toBeNull();
		expect(viewer._viewChangedSets).toBe(setsBeforeDispose + 1);
		expect(sv.windows).toBeNull();

		// Idempotent second dispose does not re-write ViewChanged.
		sv.disposeNativeView();
		expect(viewer._viewChangedSets).toBe(setsBeforeDispose + 1);
	});

	it('WebView detaches delegates, closes WebView2, and ignores late EnsureCoreWebView2Async resolution after dispose', async () => {
		const wv = new WebView();
		const native = wv.createNativeView() as any;
		wv.nativeViewProtected = native;
		wv.initNativeView();

		expect(native.NavigationStarting).toBeTypeOf('function');
		expect(native.NavigationCompleted).toBeTypeOf('function');

		const queuedOp = vi.fn();
		(wv as any)._pending.push(queuedOp);

		wv.disposeNativeView();
		expect(native.NavigationStarting).toBeNull();
		expect(native.NavigationCompleted).toBeNull();
		expect(native.closed).toBe(true);
		expect(wv.windows).toBeNull();

		// Late core readiness after dispose must NOT run queued ops or mark ready.
		native._resolveCore?.();
		await Promise.resolve();
		await Promise.resolve();
		expect(queuedOp).not.toHaveBeenCalled();
	});

	it('Frame.disposeNativeView clears back keyboard accelerators, back button Click, and action item button Click handlers', () => {
		const frame = new Frame();
		const native = frame.createNativeView() as any;
		frame.nativeViewProtected = native;
		frame.initNativeView();

		const backButton = (frame as any)._backButton;
		expect(native.KeyboardAccelerators.items.length).toBe(2);
		expect(backButton.Click).toBeTypeOf('function');

		// Simulate rebuilding action items on the frame action bar.
		const fakePage: any = {
			actionBar: {
				actionItems: {
					getVisibleItems: () => [{ text: 'Save', _raiseTap: vi.fn() }],
				},
			},
		};
		(frame as any)._rebuildActionItems(fakePage);
		const actionArea = (frame as any)._actionArea;
		expect(actionArea.Children.items.length).toBe(1);
		const actionBtn = actionArea.Children.items[0];
		expect(actionBtn.Click).toBeTypeOf('function');

		frame.disposeNativeView();
		expect(native.KeyboardAccelerators.items.length).toBe(0);
		expect(backButton.Click).toBeNull();
		expect(actionBtn.Click).toBeNull();
	});

	it('TextField neutralizes state backgrounds on secure swap, detaches delegates on dispose, and bindKeyDown falls back when AddHandler throws', () => {
		const tf = new TextField();
		const box = tf.createNativeView() as any;
		tf.nativeViewProtected = box;
		tf.initNativeView();

		expect(box.TextChanged).toBeTypeOf('function');
		expect(box._handlers.get('KeyDown')?.size).toBe(1);
		expect(box.Resources.map.has('TextControlBackgroundFocused')).toBe(true);

		(tf as any)[secureProperty.setNative](true);
		const pwd = tf.nativeViewProtected as any;
		expect(pwd).not.toBe(box);
		expect(box.TextChanged).toBeNull();
		expect(box._handlers.get('KeyDown')?.size).toBe(0);
		expect(pwd.PasswordChanged).toBeTypeOf('function');
		expect(pwd._handlers.get('KeyDown')?.size).toBe(1);
		expect(pwd.Resources.map.has('TextControlBackgroundFocused')).toBe(true);

		tf.disposeNativeView();
		expect(pwd.PasswordChanged).toBeNull();
		expect(pwd._handlers.get('KeyDown')?.size).toBe(0);

		// bindKeyDown fallback when AddHandler throws: wires KeyDown property and cleans it on dispose.
		const flakyTarget: any = {
			KeyDown: null,
			AddHandler() {
				throw new Error('boxing unsupported');
			},
		};
		const onKey = vi.fn();
		const disposeKey = bindKeyDown(flakyTarget, onKey);
		expect(flakyTarget.KeyDown).toBeTypeOf('function');
		flakyTarget.KeyDown(flakyTarget, { Key: 27 });
		expect(onKey).toHaveBeenCalledTimes(1);
		disposeKey();
		expect(flakyTarget.KeyDown).toBeNull();
	});

	it('View modal resizes with XamlRoot.Changed, dismisses on Escape, cleans up on disposeNativeView, and survives reopen during animated hide', () => {
		const xamlRoot: any = {
			RasterizationScale: 1,
			Size: { Width: 800, Height: 600 },
			Changed: null as any,
		};
		const parent: any = {
			_getRootModalHost: () => null,
			getNativeWindow: () => ({ windows: { window: { Bounds: { Width: 800, Height: 600 }, Content: { XamlRoot: xamlRoot } } } }),
			nativeViewProtected: { XamlRoot: xamlRoot },
		};

		class TestModalView extends View {
			createNativeView() {
				return new (globalThis as any).Microsoft.UI.Xaml.Controls.Grid();
			}
		}

		const modal = new TestModalView();
		modal.nativeViewProtected = modal.createNativeView();
		(modal as any)._setupAsRootView = () => {};
		(modal as any).callLoaded = () => {};
		(modal as any)._raiseShowingModallyEvent = () => {};
		(modal as any)._raiseShownModallyEvent = () => {};
		(modal as any)._tearDownUI = () => {};

		// Animated close + immediate reopen before previous animation finishes.
		let pendingAnimDone: (() => void) | null = null;
		(modal as any)._animateNativeOpacity = (_el: any, _from: number, _to: number, _dur: number, done?: () => void) => {
			if (done) pendingAnimDone = done;
		};

		const closeSpy1 = vi.fn();
		(modal as any)._showNativeModalView(parent, { fullscreen: true, animated: true, cancelable: true, closeCallback: closeSpy1 });
		const firstPopup = (modal as any)._modalPopup;
		const firstOverlay = (modal as any)._modalOverlay;

		// Resize updates overlay + stretched modal view.
		xamlRoot.Size = { Width: 1440, Height: 900 };
		xamlRoot.Changed(xamlRoot, {});
		expect(firstOverlay.Width).toBe(1440);
		expect(firstOverlay.Height).toBe(900);
		expect((modal.nativeViewProtected as any).Width).toBe(1440);

		// Press Escape -> begins animated close (deferred finalize).
		const keyHandler = Array.from(firstOverlay._handlers.get('KeyDown')!)[0] as any;
		keyHandler(firstOverlay, { Key: 27, Handled: false });
		expect(pendingAnimDone).toBeTypeOf('function');

		// Reopen BEFORE first hide animation finishes!
		const closeSpy2 = vi.fn();
		(modal as any)._showNativeModalView(parent, { fullscreen: false, animated: false, cancelable: true, closeCallback: closeSpy2 });
		const secondPopup = (modal as any)._modalPopup;
		const secondOverlay = (modal as any)._modalOverlay;
		expect(secondPopup).not.toBe(firstPopup);
		expect(secondPopup.IsOpen).toBe(true);

		// Now finish the stale first animation -> must close firstPopup without clobbering secondPopup!
		pendingAnimDone!();
		expect(firstPopup.IsOpen).toBe(false);
		expect(secondPopup.IsOpen).toBe(true);
		expect((modal as any)._modalPopup).toBe(secondPopup);

		// disposeNativeView cleans up active modal popup & listeners cleanly.
		modal.disposeNativeView();
		expect(secondPopup.IsOpen).toBe(false);
		expect(secondPopup.Closed).toBeNull();
		expect(secondOverlay._handlers.get('KeyDown')?.size ?? 0).toBe(0);
		expect(secondOverlay.KeyboardAccelerators.items.length).toBe(0);
	});
});
