import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import type { View } from '../ui/core/view';
import { layout } from '../utils/layout-helper';
import { knownFolders } from '../file-system';
import { setAutoSystemAppearanceChanged } from '../application/helpers-common';

import { WindowsNativeWindow, type WindowsWindowLifecycle } from './native-window.windows';
import { NativeWindowEvents } from './native-window-interfaces';

// Real Microsoft.UI.Xaml enum values.
const WindowActivationState = { CodeActivated: 0, Deactivated: 1, PointerActivated: 2 };
const ElementTheme = { Default: 0, Light: 1, Dark: 2 };
const FlowDirection = { LeftToRight: 0, RightToLeft: 1 };

// Fake Window: events hold the assigned delegate; throws once closed.
function createXamlWindow(size = { Width: 1200, Height: 800 }) {
	const state = {
		closed: false,
		activateCalls: 0,
		closeCalls: 0,
		size,
		content: null as unknown,
		handlers: {} as Record<string, ((sender: unknown, args?: unknown) => void) | null>,
	};

	const guard = () => {
		if (state.closed) {
			throw new Error('RO_E_CLOSED');
		}
	};

	const window: Record<string, unknown> = {
		state,
		get Bounds() {
			guard();
			return state.size;
		},
		get Content() {
			guard();
			return state.content;
		},
		set Content(value: unknown) {
			guard();
			state.content = value;
		},
		Title: '',
		Activate() {
			guard();
			state.activateCalls++;
		},
		Close() {
			guard();
			state.closeCalls++;
		},
	};

	for (const name of ['Activated', 'VisibilityChanged', 'SizeChanged', 'Closed']) {
		Object.defineProperty(window, name, {
			get: () => state.handlers[name] ?? null,
			set: (value) => {
				guard();
				state.handlers[name] = value;
			},
		});
	}

	return window as typeof window & { state: typeof state };
}

type FakeXamlWindow = ReturnType<typeof createXamlWindow>;

function raise(window: FakeXamlWindow, event: string, args?: unknown): void {
	window.state.handlers[event]?.(window, args);
}

function asXamlWindow(window: FakeXamlWindow): Microsoft.UI.Xaml.Window {
	return window as unknown as Microsoft.UI.Xaml.Window;
}

function createFakeView(native: Record<string, unknown> = { ActualTheme: ElementTheme.Light, FlowDirection: FlowDirection.LeftToRight }) {
	return {
		cssClasses: new Set<string>(),
		style: {} as Record<string, unknown>,
		isLoaded: false,
		loadedCount: 0,
		unloadedCount: 0,
		_styleScope: null,
		nativeViewProtected: native,
		_setupAsRootView() {},
		_onCssStateChange() {},
		_onRootViewReset() {},
		_tearDownUI() {},
		callLoaded() {
			this.loadedCount++;
			this.isLoaded = true;
		},
		callUnloaded() {
			this.unloadedCount++;
			this.isLoaded = false;
		},
		_getRootModalViews() {
			return [];
		},
		_nativeWindow: null,
	};
}

function asView(view: ReturnType<typeof createFakeView>): View {
	return view as unknown as View;
}

function createLifecycle() {
	return {
		activated: vi.fn(),
		visibilityChanged: vi.fn(),
		resized: vi.fn(),
		closed: vi.fn(),
	} satisfies WindowsWindowLifecycle;
}

describe('WindowsNativeWindow', () => {
	beforeEach(() => {
		vi.stubGlobal('NSWinRT', { asDelegate: (fnOrSig: unknown, maybeFn?: unknown) => (typeof fnOrSig === 'function' ? fnOrSig : maybeFn) });
		vi.stubGlobal('Microsoft', {
			UI: {
				Xaml: {
					WindowActivationState,
					ElementTheme,
					FlowDirection,
					ApplicationTheme: { Light: 0, Dark: 1 },
					Application: { Current: { RequestedTheme: 0 } },
				},
				Windowing: {},
			},
		});
	});

	afterEach(() => {
		vi.useRealTimers();
		vi.unstubAllGlobals();
	});

	it('exposes the wrapped Window through `windows`', () => {
		const xamlWindow = createXamlWindow();
		const window = new WindowsNativeWindow(asXamlWindow(xamlWindow));

		expect(window.windows?.window).toBe(xamlWindow);
	});

	it('raises activate and deactivate from the Window activation state', () => {
		const xamlWindow = createXamlWindow();
		const window = new WindowsNativeWindow(asXamlWindow(xamlWindow));
		const lifecycle = createLifecycle();
		window._attachNativeEvents(lifecycle);

		const events: string[] = [];
		window.on(NativeWindowEvents.activate, () => events.push('activate'));
		window.on(NativeWindowEvents.deactivate, () => events.push('deactivate'));

		raise(xamlWindow, 'Activated', { WindowActivationState: WindowActivationState.PointerActivated });
		raise(xamlWindow, 'Activated', { WindowActivationState: WindowActivationState.Deactivated });
		raise(xamlWindow, 'Activated', { WindowActivationState: WindowActivationState.CodeActivated });

		expect(events).toEqual(['activate', 'deactivate', 'activate']);
		expect(lifecycle.activated.mock.calls.map((call) => call[1])).toEqual([true, false, true]);
	});

	it('raises foreground and background from the Window visibility', () => {
		const xamlWindow = createXamlWindow();
		const window = new WindowsNativeWindow(asXamlWindow(xamlWindow));
		const lifecycle = createLifecycle();
		window._attachNativeEvents(lifecycle);

		const events: string[] = [];
		window.on(NativeWindowEvents.foreground, () => events.push('foreground'));
		window.on(NativeWindowEvents.background, () => events.push('background'));

		raise(xamlWindow, 'VisibilityChanged', { Visible: false });
		raise(xamlWindow, 'VisibilityChanged', { Visible: true });

		expect(events).toEqual(['background', 'foreground']);
		expect(lifecycle.visibilityChanged.mock.calls.map((call) => call[1])).toEqual([false, true]);
	});

	it('reports the close without touching the closed Window', () => {
		const xamlWindow = createXamlWindow();
		const window = new WindowsNativeWindow(asXamlWindow(xamlWindow));
		const lifecycle = createLifecycle();
		window._attachNativeEvents(lifecycle);

		xamlWindow.state.closed = true;

		expect(() => raise(xamlWindow, 'Closed')).not.toThrow();
		expect(window._surfaceGone).toBe(true);
		expect(lifecycle.closed).toHaveBeenCalledWith(window);
	});

	it('stops forwarding native events once closed', () => {
		const xamlWindow = createXamlWindow();
		const window = new WindowsNativeWindow(asXamlWindow(xamlWindow));
		const lifecycle = createLifecycle();
		window._attachNativeEvents(lifecycle);

		const activated = xamlWindow.state.handlers.Activated;
		raise(xamlWindow, 'Closed');
		activated?.(xamlWindow, { WindowActivationState: WindowActivationState.PointerActivated });

		expect(lifecycle.activated).not.toHaveBeenCalled();
	});

	it('keeps reporting the last traits after the Window closed', () => {
		const xamlWindow = createXamlWindow({ Width: 600, Height: 900 });
		const window = new WindowsNativeWindow(asXamlWindow(xamlWindow));
		window._attachNativeEvents(createLifecycle());
		window.setContent(asView(createFakeView({ ActualTheme: ElementTheme.Dark, FlowDirection: FlowDirection.RightToLeft })));

		expect(window.orientation()).toBe('portrait');
		expect(window.systemAppearance()).toBe('dark');
		expect(window.layoutDirection()).toBe('rtl');

		xamlWindow.state.closed = true;
		raise(xamlWindow, 'Closed');

		expect(window.orientation()).toBe('portrait');
		expect(window.systemAppearance()).toBe('dark');
		expect(window.layoutDirection()).toBe('rtl');
	});

	describe('setContent', () => {
		it('installs the root view as the Window content and loads it', () => {
			const xamlWindow = createXamlWindow();
			const window = new WindowsNativeWindow(asXamlWindow(xamlWindow));
			const view = createFakeView();

			window.setContent(asView(view));

			expect(xamlWindow.state.content).toBe(view.nativeViewProtected);
			expect(view.loadedCount).toBe(1);
		});

		it('raises contentLoaded before the view loads', () => {
			const window = new WindowsNativeWindow(asXamlWindow(createXamlWindow()));
			const view = createFakeView();
			let loadedAtContentLoaded: boolean;
			window.on(NativeWindowEvents.contentLoaded, () => (loadedAtContentLoaded = view.isLoaded));

			window.setContent(asView(view));

			expect(loadedAtContentLoaded).toBe(false);
		});

		it('activates the Window with its first content only', () => {
			const xamlWindow = createXamlWindow();
			const window = new WindowsNativeWindow(asXamlWindow(xamlWindow));

			expect(xamlWindow.state.activateCalls).toBe(0);

			window.setContent(asView(createFakeView()));
			window.setContent(asView(createFakeView()));

			expect(xamlWindow.state.activateCalls).toBe(1);
		});

		it('unloads the content it replaces', () => {
			const xamlWindow = createXamlWindow();
			const window = new WindowsNativeWindow(asXamlWindow(xamlWindow));
			const first = createFakeView();
			const second = createFakeView();

			window.setContent(asView(first));
			window.setContent(asView(second));

			expect(first.unloadedCount).toBe(1);
			expect(xamlWindow.state.content).toBe(second.nativeViewProtected);
		});

		it('moves a view out of the window it was in', () => {
			const firstXamlWindow = createXamlWindow();
			const secondXamlWindow = createXamlWindow();
			const first = new WindowsNativeWindow(asXamlWindow(firstXamlWindow));
			const second = new WindowsNativeWindow(asXamlWindow(secondXamlWindow));
			const view = createFakeView();

			first.setContent(asView(view));
			second.setContent(asView(view));

			expect(firstXamlWindow.state.content).toBeNull();
			expect(secondXamlWindow.state.content).toBe(view.nativeViewProtected);
			expect(first.rootView).toBeNull();
			// Moved, not torn down.
			expect(view.unloadedCount).toBe(0);
			expect(view.loadedCount).toBe(1);
		});
	});

	describe('close', () => {
		it('closes a secondary Window', () => {
			const xamlWindow = createXamlWindow();
			const window = new WindowsNativeWindow(asXamlWindow(xamlWindow));

			window.close();

			expect(xamlWindow.state.closeCalls).toBe(1);
		});

		it('closes the primary Window on desktop', () => {
			const xamlWindow = createXamlWindow();
			const window = new WindowsNativeWindow(asXamlWindow(xamlWindow), undefined, true);

			window.close();

			expect(xamlWindow.state.closeCalls).toBe(1);
		});

		it('ignores close after the native surface is gone', () => {
			const xamlWindow = createXamlWindow();
			const window = new WindowsNativeWindow(asXamlWindow(xamlWindow), undefined, true);
			window._surfaceGone = true;

			window.close();

			expect(xamlWindow.state.closeCalls).toBe(0);
		});
	});

	describe('media query context', () => {
		beforeEach(() => {
			vi.spyOn(layout, 'toDevicePixels').mockImplementation((value: number) => value * 2);
		});

		afterEach(() => {
			vi.restoreAllMocks();
		});

		it('measures the window in application device pixels', () => {
			const window = new WindowsNativeWindow(asXamlWindow(createXamlWindow({ Width: 500, Height: 900 })));
			window._attachNativeEvents(createLifecycle());
			window.setContent(asView(createFakeView({ ActualTheme: ElementTheme.Dark, FlowDirection: FlowDirection.LeftToRight })));

			expect(window._getMediaQueryContext()).toEqual({ width: 1000, height: 1800, orientation: 'portrait', systemAppearance: 'dark' });
		});

		it('reads the settled size rather than the native Window on every match', () => {
			vi.useFakeTimers();
			const xamlWindow = createXamlWindow({ Width: 500, Height: 900 });
			const window = new WindowsNativeWindow(asXamlWindow(xamlWindow));
			window._attachNativeEvents(createLifecycle());

			xamlWindow.state.size = { Width: 1200, Height: 800 };
			expect(window._getMediaQueryContext().orientation).toBe('portrait');

			raise(xamlWindow, 'SizeChanged');
			vi.runAllTimers();

			expect(window._getMediaQueryContext()).toMatchObject({ width: 2400, height: 1600, orientation: 'landscape' });
		});

		it('keeps measuring the last size once the Window closed', () => {
			const xamlWindow = createXamlWindow({ Width: 500, Height: 900 });
			const window = new WindowsNativeWindow(asXamlWindow(xamlWindow));
			window._attachNativeEvents(createLifecycle());

			xamlWindow.state.closed = true;
			raise(xamlWindow, 'Closed');

			expect(window._getMediaQueryContext()).toMatchObject({ width: 1000, height: 1800 });
		});
	});

	describe('resize', () => {
		beforeEach(() => {
			vi.useFakeTimers();
		});

		it('reports a resize once the size settles', () => {
			const xamlWindow = createXamlWindow({ Width: 1200, Height: 800 });
			const window = new WindowsNativeWindow(asXamlWindow(xamlWindow));
			const lifecycle = createLifecycle();
			window._attachNativeEvents(lifecycle);

			xamlWindow.state.size = { Width: 1000, Height: 800 };
			raise(xamlWindow, 'SizeChanged');
			xamlWindow.state.size = { Width: 900, Height: 800 };
			raise(xamlWindow, 'SizeChanged');

			expect(lifecycle.resized).not.toHaveBeenCalled();

			vi.runAllTimers();

			expect(lifecycle.resized).toHaveBeenCalledTimes(1);
		});

		it('ignores a SizeChanged that leaves the size as it was', () => {
			const xamlWindow = createXamlWindow({ Width: 1200, Height: 800 });
			const window = new WindowsNativeWindow(asXamlWindow(xamlWindow));
			const lifecycle = createLifecycle();
			window._attachNativeEvents(lifecycle);

			raise(xamlWindow, 'SizeChanged');
			vi.runAllTimers();

			expect(lifecycle.resized).not.toHaveBeenCalled();
		});

		it('flips the orientation when the aspect ratio does', () => {
			const xamlWindow = createXamlWindow({ Width: 1200, Height: 800 });
			const window = new WindowsNativeWindow(asXamlWindow(xamlWindow));
			const changes: string[] = [];
			window.on(NativeWindowEvents.orientationChanged, (args) => changes.push(args.newValue));

			expect(window.orientation()).toBe('landscape');
			expect(window._updateOrientation()).toBe(false);

			xamlWindow.state.size = { Width: 600, Height: 800 };

			expect(window._updateOrientation()).toBe(true);
			expect(changes).toEqual(['portrait']);
		});
	});

	describe('desktop windowing APIs', () => {
		const OverlappedPresenterState = { Maximized: 0, Minimized: 1, Restored: 2 };
		const TitleBarHeightOption = { Standard: 0, Tall: 1, Collapsed: 2 };
		const NonClientRegionKind = { Close: 0, Maximize: 1, Minimize: 2, Passthrough: 4 };

		function createDesktopWindow(scale = 1.5) {
			const xamlWindow = createXamlWindow();
			let closingHandler: ((sender: unknown, args: { Cancel: boolean }) => void) | null = null;
			const presenter: any = {
				State: OverlappedPresenterState.Restored,
				IsMaximizable: true,
				PreferredMinimumWidth: null,
				PreferredMinimumHeight: null,
				PreferredMaximumWidth: null,
				PreferredMaximumHeight: null,
				Minimize: vi.fn(() => {
					presenter.State = OverlappedPresenterState.Minimized;
				}),
				Maximize: vi.fn(() => {
					presenter.State = OverlappedPresenterState.Maximized;
				}),
				Restore: vi.fn(() => {
					presenter.State = OverlappedPresenterState.Restored;
				}),
			};
			const titleBar: any = {
				ExtendsContentIntoTitleBar: false,
				PreferredHeightOption: TitleBarHeightOption.Standard,
				ButtonBackgroundColor: null,
				ButtonInactiveBackgroundColor: null,
				ButtonHoverBackgroundColor: null,
				ResetToDefault: vi.fn(),
				SetDragRectangles: vi.fn(),
			};
			const nonClient: any = {
				SetRegionRects: vi.fn(),
				ClearRegionRects: vi.fn(),
			};
			const appWindow: any = {
				Id: { Value: 42 },
				Presenter: presenter,
				TitleBar: titleBar,
				SetIcon: vi.fn(),
				get Closing() {
					return closingHandler;
				},
				set Closing(value: any) {
					closingHandler = value;
				},
			};
			(xamlWindow as any).AppWindow = appWindow;
			xamlWindow.state.content = { ActualTheme: ElementTheme.Light, FlowDirection: FlowDirection.LeftToRight, XamlRoot: { RasterizationScale: scale } };

			vi.stubGlobal('Microsoft', {
				UI: {
					Xaml: {
						WindowActivationState,
						ElementTheme,
						FlowDirection,
						ApplicationTheme: { Light: 0, Dark: 1 },
						Application: { Current: { RequestedTheme: 0 } },
					},
					Windowing: {
						OverlappedPresenterState,
						TitleBarHeightOption,
						AppWindowTitleBar: { IsCustomizationSupported: () => true },
					},
					Input: {
						NonClientRegionKind,
						InputNonClientPointerSource: {
							GetForWindowId: vi.fn(() => nonClient),
						},
					},
				},
			});

			const win = new WindowsNativeWindow(asXamlWindow(xamlWindow), 'desktop', true);
			return { win, xamlWindow, appWindow, presenter, titleBar, nonClient };
		}

		it('wires cancelable AppWindow.Closing event and detaches it on teardown', () => {
			const { win, appWindow } = createDesktopWindow();
			win._attachNativeEvents(createLifecycle());
			expect(typeof appWindow.Closing).toBe('function');

			const nativeArgs = { Cancel: false };
			win.on(NativeWindowEvents.closing, (args) => {
				expect(args.window).toBe(win);
				expect(args.cancel).toBe(false);
				args.cancel = true;
			});

			appWindow.Closing(appWindow, nativeArgs);
			expect(nativeArgs.Cancel).toBe(true);

			win.off(NativeWindowEvents.closing);
			const secondArgs = { Cancel: false };
			appWindow.Closing(appWindow, secondArgs);
			expect(secondArgs.Cancel).toBe(false);

			(win as any)._detachNativeEvents();
			expect(appWindow.Closing).toBeNull();
		});

		it('supports minimize, maximize, restore, isMaximized, isMinimized, and ignores calls after close', () => {
			const { win, presenter } = createDesktopWindow();

			expect(win.isMaximized).toBe(false);
			expect(win.isMinimized).toBe(false);

			win.maximize();
			expect(presenter.Maximize).toHaveBeenCalledTimes(1);
			expect(win.isMaximized).toBe(true);

			win.minimize();
			expect(presenter.Minimize).toHaveBeenCalledTimes(1);
			expect(win.isMinimized).toBe(true);

			win.restore();
			expect(presenter.Restore).toHaveBeenCalledTimes(1);
			expect(win.isMaximized).toBe(false);
			expect(win.isMinimized).toBe(false);

			presenter.IsMaximizable = false;
			win.maximize();
			expect(presenter.Maximize).toHaveBeenCalledTimes(1);

			win._surfaceGone = true;
			win.minimize();
			win.restore();
			expect(win.isMaximized).toBe(false);
			expect(win.isMinimized).toBe(false);
			expect(presenter.Minimize).toHaveBeenCalledTimes(1);
			expect(presenter.Restore).toHaveBeenCalledTimes(1);
		});

		it('scales setMinSize and setMaxSize from DIPs to physical pixels and supports null clear', () => {
			const { win, presenter } = createDesktopWindow(1.5);

			win.setMinSize(700, 500);
			expect(presenter.PreferredMinimumWidth).toBe(1050);
			expect(presenter.PreferredMinimumHeight).toBe(750);

			win.setMaxSize(1200, 900);
			expect(presenter.PreferredMaximumWidth).toBe(1800);
			expect(presenter.PreferredMaximumHeight).toBe(1350);

			win.setMinSize(null, null);
			win.setMaxSize(null, null);
			expect(presenter.PreferredMinimumWidth).toBeNull();
			expect(presenter.PreferredMinimumHeight).toBeNull();
			expect(presenter.PreferredMaximumWidth).toBeNull();
			expect(presenter.PreferredMaximumHeight).toBeNull();
		});

		it('configures custom titlebar, drag, passthrough, and Snap Layout maximize regions', () => {
			const { win, titleBar, nonClient } = createDesktopWindow(2);

			expect(
				win.setCustomTitleBar(true, {
					preferredHeightOption: 'collapsed',
					buttonHoverBackgroundColor: { a: 32, r: 255, g: 255, b: 255 },
				}),
			).toBe(true);
			expect(titleBar.ExtendsContentIntoTitleBar).toBe(true);
			expect(titleBar.PreferredHeightOption).toBe(TitleBarHeightOption.Collapsed);
			expect(titleBar.ButtonBackgroundColor).toEqual({ A: 0, R: 0, G: 0, B: 0 });
			expect(titleBar.ButtonHoverBackgroundColor).toEqual({ A: 32, R: 255, G: 255, B: 255 });

			expect(
				win.setDragRegions(
					[
						{ x: 10, y: 0, width: 400, height: 46 },
						{ x: 0, y: 0, width: 0, height: 46 },
					],
					[{ x: 410, y: 0, width: 80, height: 46 }],
					[{ x: 490, y: 0, width: 46, height: 46 }],
				),
			).toBe(true);

			expect(titleBar.SetDragRectangles).toHaveBeenCalledWith([{ X: 20, Y: 0, Width: 800, Height: 92 }]);
			expect(nonClient.SetRegionRects).toHaveBeenCalledWith(NonClientRegionKind.Passthrough, [{ X: 820, Y: 0, Width: 160, Height: 92 }]);
			expect(nonClient.SetRegionRects).toHaveBeenCalledWith(NonClientRegionKind.Maximize, [{ X: 980, Y: 0, Width: 92, Height: 92 }]);

			expect(win.setDragRegions([], [], [])).toBe(true);
			expect(nonClient.ClearRegionRects).toHaveBeenCalledWith(NonClientRegionKind.Passthrough);
			expect(nonClient.ClearRegionRects).toHaveBeenCalledWith(NonClientRegionKind.Maximize);

			expect(win.setCustomTitleBar(false)).toBe(true);
			expect(titleBar.ExtendsContentIntoTitleBar).toBe(false);
			expect(titleBar.ResetToDefault).toHaveBeenCalledTimes(1);
			expect(nonClient.ClearRegionRects).toHaveBeenCalledTimes(4);
		});

		it('sets window icon via AppWindow.SetIcon with normalized path, expands ~/ and ~\\, and rejects empty relative paths', () => {
			const { win, appWindow } = createDesktopWindow();
			vi.spyOn(knownFolders, 'currentApp').mockReturnValue({ path: 'D:/apps/dyad/app' } as any);

			expect(win.setIcon('D:/apps/dyad/Assets/icon.ico')).toBe(true);
			expect(appWindow.SetIcon).toHaveBeenCalledWith('D:\\apps\\dyad\\Assets\\icon.ico');

			expect(win.setIcon('~/assets/app.ico')).toBe(true);
			expect(appWindow.SetIcon).toHaveBeenCalledWith('D:\\apps\\dyad\\app\\assets\\app.ico');

			expect(win.setIcon('~\\assets\\win.ico')).toBe(true);
			expect(appWindow.SetIcon).toHaveBeenCalledWith('D:\\apps\\dyad\\app\\assets\\win.ico');

			expect(win.setIcon('')).toBe(false);
			expect(win.setIcon('~/')).toBe(false);
			expect(win.setIcon('~\\')).toBe(false);
		});

		it('delegates chrome APIs to NativeScriptHost.WindowChrome when available', () => {
			const { win, xamlWindow, appWindow, presenter, titleBar, nonClient } = createDesktopWindow(1.5);
			const windowChrome = {
				GetWindowScale: vi.fn(() => 2.25),
				SetCustomTitleBar: vi.fn(() => true),
				SetDragRegions: vi.fn(() => true),
				SetMinMaxSize: vi.fn(() => true),
				SetWindowIcon: vi.fn(() => true),
			};
			vi.stubGlobal('NativeScriptHost', { WindowChrome: windowChrome });

			expect(
				win.setCustomTitleBar(true, {
					preferredHeightOption: 'collapsed',
					buttonForegroundColor: { r: 10, g: 20, b: 30 },
				}),
			).toBe(true);
			expect(windowChrome.SetCustomTitleBar).toHaveBeenCalledWith(xamlWindow, true, 2);
			expect(titleBar.ButtonForegroundColor).toEqual({ A: 255, R: 10, G: 20, B: 30 });

			expect(
				win.setDragRegions(
					[
						{ x: -10, y: -5, width: 50, height: 30 },
						{ x: -40, y: 0, width: 20, height: 30 },
					],
					[{ x: 100, y: 0, width: 40, height: 30 }],
					[{ x: 140, y: 0, width: 46, height: 30 }],
				),
			).toBe(true);
			expect(windowChrome.SetDragRegions).toHaveBeenCalledWith(xamlWindow, [0, 0, 40, 25], [100, 0, 40, 30], [140, 0, 46, 30]);
			expect(titleBar.SetDragRectangles).not.toHaveBeenCalled();
			expect(nonClient.SetRegionRects).not.toHaveBeenCalled();

			win.setMinSize(600, 400);
			expect(windowChrome.SetMinMaxSize).toHaveBeenCalledWith(xamlWindow, 600, 400, 0, 0);
			win.setMaxSize(1400, 900);
			expect(windowChrome.SetMinMaxSize).toHaveBeenCalledWith(xamlWindow, 600, 400, 1400, 900);
			win.setMinSize(null, null);
			expect(windowChrome.SetMinMaxSize).toHaveBeenCalledWith(xamlWindow, 0, 0, 1400, 900);
			expect(presenter.PreferredMinimumWidth).toBeNull();

			expect(win.setIcon('D:/apps/dyad/app.ico')).toBe(true);
			expect(windowChrome.SetWindowIcon).toHaveBeenCalledWith(xamlWindow, 'D:\\apps\\dyad\\app.ico');
			expect(appWindow.SetIcon).not.toHaveBeenCalled();
		});

		it('resets PreferredHeightOption to Standard before turning ExtendsContentIntoTitleBar off and clears Caption/Passthrough/Maximize', () => {
			const { win, titleBar, nonClient } = createDesktopWindow();
			const ops: string[] = [];
			let extended = true;
			let heightOpt = TitleBarHeightOption.Collapsed;
			Object.defineProperty(titleBar, 'ExtendsContentIntoTitleBar', {
				get: () => extended,
				set: (val: boolean) => {
					if (!val && heightOpt === TitleBarHeightOption.Collapsed) {
						throw new Error('E_INVALIDARG');
					}
					ops.push(`extend:${val}`);
					extended = val;
				},
			});
			Object.defineProperty(titleBar, 'PreferredHeightOption', {
				get: () => heightOpt,
				set: (val: number) => {
					ops.push(`height:${val}`);
					heightOpt = val;
				},
			});
			(Microsoft.UI.Input.NonClientRegionKind as any).Caption = 6;

			expect(win.setCustomTitleBar(false)).toBe(true);
			expect(ops).toEqual([`height:${TitleBarHeightOption.Standard}`, 'extend:false']);
			expect(nonClient.ClearRegionRects).toHaveBeenCalledWith(6);
			expect(nonClient.ClearRegionRects).toHaveBeenCalledWith(NonClientRegionKind.Passthrough);
			expect(nonClient.ClearRegionRects).toHaveBeenCalledWith(NonClientRegionKind.Maximize);
		});

		it('prefers InputNonClientPointerSource Caption, clamps negative coords, isolates region errors, and returns false on partial failure', () => {
			const { win, titleBar, nonClient } = createDesktopWindow(1.5);
			(Microsoft.UI.Input.NonClientRegionKind as any).Caption = 6;

			expect(win.setDragRegions([{ x: -10, y: -4, width: 50, height: 34 }], [{ x: 40, y: 0, width: 20, height: 30 }])).toBe(true);
			expect(nonClient.SetRegionRects).toHaveBeenCalledWith(6, [{ X: 0, Y: 0, Width: 60, Height: 45 }]);
			expect(titleBar.SetDragRectangles).not.toHaveBeenCalled();

			// If Caption throws, fall back to SetDragRectangles; if both fail, Passthrough/Maximize still apply and return false.
			nonClient.SetRegionRects.mockImplementation((kind: number) => {
				if (kind === 6) {
					throw new Error('caption boom');
				}
			});
			titleBar.SetDragRectangles.mockImplementation(() => {
				throw new Error('drag rects boom');
			});

			expect(win.setDragRegions([{ x: 0, y: 0, width: 100, height: 40 }], [{ x: 100, y: 0, width: 40, height: 40 }], [{ x: 140, y: 0, width: 46, height: 40 }])).toBe(false);
			expect(nonClient.SetRegionRects).toHaveBeenCalledWith(NonClientRegionKind.Passthrough, [{ X: 150, Y: 0, Width: 60, Height: 60 }]);
			expect(nonClient.SetRegionRects).toHaveBeenCalledWith(NonClientRegionKind.Maximize, [{ X: 210, Y: 0, Width: 69, Height: 60 }]);
		});

		it('emits cancelable closing on programmatic win.close(), guards re-entrancy, and avoids double-firing via AppWindow.Closing', () => {
			const { win, xamlWindow, appWindow } = createDesktopWindow();
			win._attachNativeEvents(createLifecycle());

			// Cancel via listener -> native Close() must not run.
			let closingCount = 0;
			const cancelListener = (args: any) => {
				closingCount++;
				args.cancel = true;
				// Re-entrant close() must be ignored.
				win.close();
			};
			win.on(NativeWindowEvents.closing, cancelListener);
			win.close();
			expect(closingCount).toBe(1);
			expect(xamlWindow.state.closeCalls).toBe(0);

			// Allow close -> even if native Close() synchronously fires AppWindow.Closing, closing fires once.
			win.off(NativeWindowEvents.closing, cancelListener);
			closingCount = 0;
			win.on(NativeWindowEvents.closing, () => {
				closingCount++;
			});
			const origClose = xamlWindow.Close;
			xamlWindow.Close = () => {
				appWindow.Closing?.(appWindow, { Cancel: false });
				origClose();
			};

			win.close();
			expect(closingCount).toBe(1);
			expect(xamlWindow.state.closeCalls).toBe(1);
		});

		it('preserves nativeArgs.Cancel = true even if a later closing listener throws', () => {
			const { win, appWindow } = createDesktopWindow();
			win._attachNativeEvents(createLifecycle());

			win.on(NativeWindowEvents.closing, (args) => {
				args.cancel = true;
			});
			win.on(NativeWindowEvents.closing, () => {
				throw new Error('second listener boom');
			});

			const nativeArgs = { Cancel: false };
			expect(() => appWindow.Closing(appWindow, nativeArgs)).toThrow(/second listener boom/);
			expect(nativeArgs.Cancel).toBe(true);
		});

		it('re-applies stored DIP min/max bounds on setContent and XamlRoot.Changed and catches presenter throws', () => {
			const { win, presenter } = createDesktopWindow(1);
			// Set bounds before content exists (scale 1), then install content at scale 2.
			win.setMinSize(500, 300);
			expect(presenter.PreferredMinimumWidth).toBe(500);

			const xamlRoot: any = { RasterizationScale: 2, Changed: null };
			const view = createFakeView({ ActualTheme: ElementTheme.Light, FlowDirection: FlowDirection.LeftToRight, XamlRoot: xamlRoot });
			win.setContent(asView(view));

			expect(presenter.PreferredMinimumWidth).toBe(1000);
			expect(presenter.PreferredMinimumHeight).toBe(600);
			expect(typeof xamlRoot.Changed).toBe('function');

			// DPI changes to 1.5 -> XamlRoot.Changed re-applies stored DIP bounds.
			xamlRoot.RasterizationScale = 1.5;
			xamlRoot.Changed(xamlRoot, {});
			expect(presenter.PreferredMinimumWidth).toBe(750);
			expect(presenter.PreferredMinimumHeight).toBe(450);

			// Presenter throws (e.g. RO_E_CLOSED) -> caught cleanly.
			Object.defineProperty(presenter, 'State', {
				get: () => {
					throw new Error('RO_E_CLOSED');
				},
			});
			Object.defineProperty(presenter, 'PreferredMinimumWidth', {
				set: () => {
					throw new Error('RO_E_CLOSED');
				},
			});
			expect(win.isMaximized).toBe(false);
			expect(() => win.setMinSize(600, 400)).not.toThrow();
		});

		it('preserves custom titlebar button colors across setContent and appearance updates and respects autoSystemAppearanceChanged=false', () => {
			const { win, titleBar } = createDesktopWindow();
			const customFg = { r: 11, g: 22, b: 33 };
			const customHover = { a: 44, r: 55, g: 66, b: 77 };

			expect(
				win.setCustomTitleBar(true, {
					buttonForegroundColor: customFg,
					buttonHoverBackgroundColor: customHover,
				}),
			).toBe(true);

			win.setContent(asView(createFakeView({ ActualTheme: ElementTheme.Dark, FlowDirection: FlowDirection.LeftToRight })));
			expect(titleBar.ButtonForegroundColor).toEqual({ A: 255, R: 11, G: 22, B: 33 });
			expect(titleBar.ButtonHoverBackgroundColor).toEqual({ A: 44, R: 55, G: 66, B: 77 });

			win._setSystemAppearance('light');
			expect(titleBar.ButtonForegroundColor).toEqual({ A: 255, R: 11, G: 22, B: 33 });
			expect(titleBar.ButtonHoverBackgroundColor).toEqual({ A: 44, R: 55, G: 66, B: 77 });

			// With autoSystemAppearanceChanged disabled, setContent does not overwrite titlebar foreground.
			setAutoSystemAppearanceChanged(false);
			try {
				titleBar.ForegroundColor = { A: 255, R: 9, G: 9, B: 9 };
				win.setContent(asView(createFakeView({ ActualTheme: ElementTheme.Light, FlowDirection: FlowDirection.LeftToRight })));
				expect(titleBar.ForegroundColor).toEqual({ A: 255, R: 9, G: 9, B: 9 });
			} finally {
				setAutoSystemAppearanceChanged(true);
			}
		});
	});
});
