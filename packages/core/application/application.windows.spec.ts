import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../ui/styling/font', () => ({
	windows: {
		triggerFontScan: vi.fn(),
	},
}));

function makeNativeWindowStub() {
	const stub: any = {
		Activated: null,
		VisibilityChanged: null,
		SizeChanged: null,
		Closed: null,
		Content: null,
		Title: '',
		Bounds: { Width: 1000, Height: 650 },
		Activate: vi.fn(),
		Close: vi.fn(() => {
			if (typeof stub.Closed === 'function') {
				stub.Closed();
			}
		}),
	};
	return stub;
}

interface SetupOptions {
	appHost?: Record<string, unknown>;
	currentApp?: Record<string, unknown>;
	sendExitSupportedEvent?: boolean;
	windowCount?: number;
}

async function setupApp(opts: SetupOptions = {}) {
	if (opts.appHost !== undefined) {
		(globalThis as any).NativeScriptHost = { AppHost: opts.appHost };
	} else {
		delete (globalThis as any).NativeScriptHost;
	}

	(globalThis as any).Microsoft = {
		UI: {
			Xaml: {
				Application: { Current: opts.currentApp ?? {} },
				WindowActivationState: { Deactivated: 0 },
				ElementTheme: { Light: 1, Dark: 2 },
				ApplicationTheme: { Light: 0, Dark: 1 },
				FlowDirection: { RightToLeft: 1 },
			},
		},
	};

	const { WindowsApplication } = await import('./application.windows');
	const { WindowsNativeWindow } = await import('../native-window/native-window.windows');

	const app = new WindowsApplication();
	if (opts.sendExitSupportedEvent) {
		(app as any).setupLifecycleEvents();
		(globalThis as any).__nsOnAppEvent(7, undefined);
	}

	const count = opts.windowCount ?? 1;
	const windows = Array.from({ length: count }, (_, i) => {
		const win = new WindowsNativeWindow(makeNativeWindowStub(), `w${i}`, i === 0);
		win._attachNativeEvents((app as any)._windowLifecycle);
		app._registerWindow(win);
		return win;
	});

	return { app, windows };
}

describe('WindowsApplication host shutdown', () => {
	const originalMicrosoft = (globalThis as any).Microsoft;
	const originalWindows = (globalThis as any).Windows;
	const originalNSWinRT = (globalThis as any).NSWinRT;
	const originalNativeScriptHost = (globalThis as any).NativeScriptHost;
	const originalOnAppEvent = (globalThis as any).__nsOnAppEvent;

	beforeEach(() => {
		vi.resetModules();
		delete (globalThis as any).NativeScriptHost;
		(globalThis as any).NSWinRT = {
			asDelegate: (fnOrSig: any, maybeFn?: any) => (typeof fnOrSig === 'function' ? fnOrSig : maybeFn),
		};
		(globalThis as any).Windows = {
			ApplicationModel: {
				Package: {
					get Current() {
						throw new Error('unpackaged');
					},
				},
			},
			UI: {
				ViewManagement: {
					UISettings: class {},
				},
			},
		};
	});

	afterEach(() => {
		if (originalMicrosoft === undefined) delete (globalThis as any).Microsoft;
		else (globalThis as any).Microsoft = originalMicrosoft;
		if (originalWindows === undefined) delete (globalThis as any).Windows;
		else (globalThis as any).Windows = originalWindows;
		if (originalNSWinRT === undefined) delete (globalThis as any).NSWinRT;
		else (globalThis as any).NSWinRT = originalNSWinRT;
		if (originalNativeScriptHost === undefined) delete (globalThis as any).NativeScriptHost;
		else (globalThis as any).NativeScriptHost = originalNativeScriptHost;
		if (originalOnAppEvent === undefined) delete (globalThis as any).__nsOnAppEvent;
		else (globalThis as any).__nsOnAppEvent = originalOnAppEvent;
		vi.restoreAllMocks();
	});

	it.each([
		{
			name: 'prefers NativeScriptHost.AppHost.RequestShutdown() even without ExitSupported event',
			useHostRequest: true,
			useAppRequest: true,
			hostExitSupported: true,
			appExitSupported: true,
			sendEvent: false,
			expected: { hostReq: 1, appReq: 0, exit: 0 },
		},
		{
			name: 'falls back to Application.Current.RequestShutdown() when AppHost is absent',
			useHostRequest: false,
			useAppRequest: true,
			hostExitSupported: undefined,
			appExitSupported: true,
			sendEvent: false,
			expected: { hostReq: 0, appReq: 1, exit: 0 },
		},
		{
			name: 'calls Exit() when RequestShutdown is absent and AppHost.ExitSupported is true',
			useHostRequest: false,
			useAppRequest: false,
			hostExitSupported: true,
			appExitSupported: undefined,
			sendEvent: false,
			expected: { hostReq: 0, appReq: 0, exit: 1 },
		},
		{
			name: 'calls Exit() when AppHost is absent and Application.Current.ExitSupported is true',
			useHostRequest: false,
			useAppRequest: false,
			hostExitSupported: undefined,
			appExitSupported: true,
			sendEvent: false,
			expected: { hostReq: 0, appReq: 0, exit: 1 },
		},
		{
			name: 'calls Exit() when legacy AppEventKind.ExitSupported (7) was received',
			useHostRequest: false,
			useAppRequest: false,
			hostExitSupported: undefined,
			appExitSupported: undefined,
			sendEvent: true,
			expected: { hostReq: 0, appReq: 0, exit: 1 },
		},
		{
			name: 'does not call Exit() on older hosts with neither RequestShutdown nor ExitSupported',
			useHostRequest: false,
			useAppRequest: false,
			hostExitSupported: undefined,
			appExitSupported: undefined,
			sendEvent: false,
			expected: { hostReq: 0, appReq: 0, exit: 0 },
		},
		{
			name: 'honors explicit NativeScriptHost.AppHost.ExitSupported === false and skips fallback Exit()',
			useHostRequest: true,
			useAppRequest: true,
			hostExitSupported: false,
			appExitSupported: true,
			sendEvent: true,
			expected: { hostReq: 0, appReq: 0, exit: 0 },
		},
	])('$name', async ({ useHostRequest, useAppRequest, hostExitSupported, appExitSupported, sendEvent, expected }) => {
		const hostReq = vi.fn();
		const appReq = vi.fn();
		const exit = vi.fn();

		const appHost =
			useHostRequest || hostExitSupported !== undefined
				? {
						...(hostExitSupported !== undefined ? { ExitSupported: hostExitSupported } : {}),
						...(useHostRequest ? { RequestShutdown: hostReq } : {}),
					}
				: undefined;

		const currentApp = {
			...(appExitSupported !== undefined ? { ExitSupported: appExitSupported } : {}),
			...(useAppRequest ? { RequestShutdown: appReq } : {}),
			Exit: exit,
		};

		const { windows } = await setupApp({ appHost, currentApp, sendExitSupportedEvent: sendEvent });
		windows[0].close();

		expect(hostReq).toHaveBeenCalledTimes(expected.hostReq);
		expect(appReq).toHaveBeenCalledTimes(expected.appReq);
		expect(exit).toHaveBeenCalledTimes(expected.exit);
	});

	it('does not shut down while another window remains open', async () => {
		const hostReq = vi.fn();
		const { windows } = await setupApp({
			appHost: { ExitSupported: true, RequestShutdown: hostReq },
			windowCount: 2,
		});

		windows[0].close();
		expect(hostReq).not.toHaveBeenCalled();

		windows[1].close();
		expect(hostReq).toHaveBeenCalledTimes(1);
	});

	it('logs and does not fall through to Exit() if RequestShutdown throws', async () => {
		const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
		const exit = vi.fn();
		const { windows } = await setupApp({
			appHost: {
				ExitSupported: true,
				RequestShutdown: () => {
					throw new Error('shutdown boom');
				},
			},
			currentApp: { ExitSupported: true, Exit: exit },
		});

		expect(() => windows[0].close()).not.toThrow();
		expect(exit).not.toHaveBeenCalled();
		expect(warn).toHaveBeenCalledTimes(1);
	});

	it('catches and logs if Application.Current.Exit() throws', async () => {
		const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
		const { windows } = await setupApp({
			currentApp: {
				ExitSupported: true,
				Exit: () => {
					throw new Error('exit boom');
				},
			},
		});

		expect(() => windows[0].close()).not.toThrow();
		expect(warn).toHaveBeenCalledTimes(1);
	});

	it('still requests host shutdown when close or exit listeners throw', async () => {
		const hostReq = vi.fn();
		const { app, windows } = await setupApp({
			appHost: { ExitSupported: true, RequestShutdown: hostReq },
		});

		windows[0].on('close', () => {
			throw new Error('close listener boom');
		});
		vi.spyOn(app, 'notifyExit').mockImplementation(() => {
			throw new Error('exit listener boom');
		});

		expect(() => windows[0].close()).toThrow(/exit listener boom/);
		expect(hostReq).toHaveBeenCalledTimes(1);
	});

	it('invokes RequestShutdown only once when a re-entrant windowClose closes the last remaining window', async () => {
		const hostReq = vi.fn();
		const { app, windows } = await setupApp({
			appHost: { ExitSupported: true, RequestShutdown: hostReq },
			windowCount: 2,
		});

		const origUnregister = app._unregisterWindow.bind(app);
		vi.spyOn(app, '_unregisterWindow').mockImplementation((win) => {
			origUnregister(win);
			if (win === windows[0]) {
				windows[1].close();
			}
		});

		windows[0].close();
		expect(hostReq).toHaveBeenCalledTimes(1);
	});

	it('retains a single UISettings, marshals ColorValuesChanged to UI thread, and tracks live OS theme changes', async () => {
		let foregroundR = 0; // light mode initially
		let createdUi: any = null;
		let constructCount = 0;
		const runOnUiThread = vi.fn((fn: () => void) => fn());
		(global as any).__nsRunOnUIThread = runOnUiThread;

		class FakeUISettings {
			ColorValuesChanged: (() => void) | null = null;
			constructor() {
				constructCount++;
				createdUi = this;
			}
			GetColorValue() {
				return { R: foregroundR, G: foregroundR, B: foregroundR, A: 255 };
			}
		}

		(globalThis as any).Windows = {
			ApplicationModel: {
				Package: {
					get Current() {
						throw new Error('unpackaged');
					},
				},
			},
			UI: {
				ViewManagement: {
					UISettings: FakeUISettings,
					UIColorType: { Foreground: 1 },
				},
			},
		};

		const hostReq = vi.fn();
		const { app, windows } = await setupApp({
			appHost: { ExitSupported: true, RequestShutdown: hostReq },
			currentApp: { RequestedTheme: 0 }, // stays Light
		});
		(app as any).setupLifecycleEvents();

		// Single UISettings instance is shared between watchSystemAppearance and getWindowSystemAppearance.
		expect(constructCount).toBe(1);
		expect(typeof createdUi.ColorValuesChanged).toBe('function');
		expect(windows[0].systemAppearance()).toBe('light');
		expect(constructCount).toBe(1);

		const changes: string[] = [];
		windows[0].on('systemAppearanceChanged', (args: any) => changes.push(args.newValue));

		// Simulate OS switching to dark mode while Application.Current.RequestedTheme remains Light.
		foregroundR = 255;
		createdUi.ColorValuesChanged();

		expect(runOnUiThread).toHaveBeenCalledTimes(1);
		expect(changes).toEqual(['dark']);
		expect(windows[0].systemAppearance()).toBe('dark');
		expect(constructCount).toBe(1);

		// Closing the last window detaches UISettings cleanly.
		windows[0].close();
		expect(createdUi.ColorValuesChanged).toBeNull();
		delete (global as any).__nsRunOnUIThread;
	});

	it('keeps UISettings watch live when AppHost.ExitSupported is false and detaches on AppEventKind.Exit', async () => {
		let createdUi: any = null;
		class FakeUISettings {
			ColorValuesChanged: (() => void) | null = null;
			constructor() {
				createdUi = this;
			}
			GetColorValue() {
				return { R: 0, G: 0, B: 0, A: 255 };
			}
		}

		(globalThis as any).Windows = {
			ApplicationModel: {
				Package: {
					get Current() {
						throw new Error('unpackaged');
					},
				},
			},
			UI: {
				ViewManagement: {
					UISettings: FakeUISettings,
					UIColorType: { Foreground: 1 },
				},
			},
		};

		const { app, windows } = await setupApp({
			appHost: { ExitSupported: false, RequestShutdown: vi.fn() },
		});
		(app as any).setupLifecycleEvents();
		expect(typeof createdUi.ColorValuesChanged).toBe('function');

		// Stay-alive host: closing the window must NOT detach UISettings or latch shutdown.
		windows[0].close();
		expect(typeof createdUi.ColorValuesChanged).toBe('function');
		expect((app as any)._hostShutdownRequested).toBe(false);

		// AppEventKind.Exit (6) detaches the watch.
		(globalThis as any).__nsOnAppEvent(6, undefined);
		expect(createdUi.ColorValuesChanged).toBeNull();
	});

	it('does not run ColorValuesChanged updates off the UI thread when __nsRunOnUIThread is unavailable', async () => {
		let foregroundR = 0;
		let createdUi: any = null;
		delete (global as any).__nsRunOnUIThread;

		class FakeUISettings {
			ColorValuesChanged: (() => void) | null = null;
			constructor() {
				createdUi = this;
			}
			GetColorValue() {
				return { R: foregroundR, G: foregroundR, B: foregroundR, A: 255 };
			}
		}

		(globalThis as any).Windows = {
			UI: {
				ViewManagement: {
					UISettings: FakeUISettings,
					UIColorType: { Foreground: 1 },
				},
			},
		};

		const { app, windows } = await setupApp();
		(app as any).setupLifecycleEvents();
		expect(windows[0].systemAppearance()).toBe('light');

		const changes: string[] = [];
		windows[0].on('systemAppearanceChanged', (args: any) => changes.push(args.newValue));

		foregroundR = 255;
		createdUi.ColorValuesChanged();
		expect(changes).toEqual([]);
	});

	it('rolls back watchSystemAppearance cleanly when assigning ColorValuesChanged throws so retry succeeds', async () => {
		let shouldThrow = true;
		let assigned: (() => void) | null = null;

		class FlakyUISettings {
			get ColorValuesChanged() {
				return assigned;
			}
			set ColorValuesChanged(val: (() => void) | null) {
				if (shouldThrow && val !== null) {
					throw new Error('transient COM error');
				}
				assigned = val;
			}
		}

		(globalThis as any).Windows = {
			UI: {
				ViewManagement: {
					UISettings: FlakyUISettings,
				},
			},
		};

		const { watchSystemAppearance } = await import('./window-helper.windows');
		const first = vi.fn();
		const disposeFirst = watchSystemAppearance(first);
		expect(assigned).toBeNull();
		disposeFirst();

		shouldThrow = false;
		const second = vi.fn();
		const disposeSecond = watchSystemAppearance(second);
		expect(typeof assigned).toBe('function');
		assigned!();
		expect(first).not.toHaveBeenCalled();
		expect(second).toHaveBeenCalledTimes(1);

		disposeSecond();
		expect(assigned).toBeNull();
	});

	it('honors explicit content.RequestedTheme ahead of OS UISettings while following live UISettings on ElementTheme.Default', async () => {
		let foregroundR = 255; // OS dark
		class FakeUISettings {
			GetColorValue() {
				return { R: foregroundR, G: foregroundR, B: foregroundR, A: 255 };
			}
		}

		(globalThis as any).Windows = {
			UI: {
				ViewManagement: {
					UISettings: FakeUISettings,
					UIColorType: { Foreground: 1 },
				},
			},
		};
		(globalThis as any).Microsoft = {
			UI: {
				Xaml: {
					ElementTheme: { Default: 0, Light: 1, Dark: 2 },
					ApplicationTheme: { Light: 0, Dark: 1 },
					Application: { Current: { RequestedTheme: 0 } },
				},
			},
		};

		const { getWindowSystemAppearance } = await import('./window-helper.windows');

		// Explicit Light content overrides OS dark mode.
		expect(getWindowSystemAppearance({ Content: { RequestedTheme: 1 } } as any)).toBe('light');
		// Default (0) follows live OS UISettings.
		expect(getWindowSystemAppearance({ Content: { RequestedTheme: 0 } } as any)).toBe('dark');
		foregroundR = 0;
		expect(getWindowSystemAppearance({ Content: { RequestedTheme: 0 } } as any)).toBe('light');
	});

	it('preserves extended custom titlebar transparent button backgrounds and optional custom button colors', async () => {
		const { setWindowTitleBarAppearance } = await import('./window-helper.windows');
		const customFg = { A: 255, R: 12, G: 34, B: 56 };
		const customHover = { A: 40, R: 200, G: 200, B: 200 };
		const bar: any = {
			ExtendsContentIntoTitleBar: true,
			ButtonBackgroundColor: { A: 0, R: 0, G: 0, B: 0 },
			ButtonInactiveBackgroundColor: { A: 0, R: 0, G: 0, B: 0 },
			ButtonForegroundColor: customFg,
			ButtonHoverBackgroundColor: customHover,
		};
		(globalThis as any).Microsoft = { UI: { Windowing: {} } };

		expect(setWindowTitleBarAppearance({ AppWindow: { TitleBar: bar } } as any, 'dark', { preserveButtonColors: true })).toBe(true);
		expect(bar.ButtonBackgroundColor).toEqual({ A: 0, R: 0, G: 0, B: 0 });
		expect(bar.ButtonInactiveBackgroundColor).toEqual({ A: 0, R: 0, G: 0, B: 0 });
		expect(bar.ButtonForegroundColor).toEqual(customFg);
		expect(bar.ButtonHoverBackgroundColor).toEqual(customHover);

		// Without preserveButtonColors, foreground updates for dark/light while transparent backgrounds stay untouched.
		expect(setWindowTitleBarAppearance({ AppWindow: { TitleBar: bar } } as any, 'dark')).toBe(true);
		expect(bar.ButtonBackgroundColor).toEqual({ A: 0, R: 0, G: 0, B: 0 });
		expect(bar.ButtonForegroundColor).toEqual({ A: 255, R: 255, G: 255, B: 255 });
	});
});
