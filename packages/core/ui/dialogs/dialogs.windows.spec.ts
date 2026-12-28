import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { confirm, alert } from './index.windows';
import { setPrimaryWindow } from '../../application/window-helper.windows';

describe('Windows overlay dialogs (resize tracking, topmost Escape stack, cleanup)', () => {
	const prevGlobals = {
		Microsoft: (globalThis as any).Microsoft,
		NSWinRT: (globalThis as any).NSWinRT,
	};

	let createdPopups: any[];
	let xamlRoot: any;

	beforeEach(() => {
		createdPopups = [];
		xamlRoot = {
			RasterizationScale: 1,
			Size: { Width: 800, Height: 600 },
			Changed: null as any,
		};

		(globalThis as any).NSWinRT = {
			asDelegate: (_type: string, fn: any) => fn,
		};

		const makeChildren = () => ({
			items: [] as any[],
			Append(el: any) {
				this.items.push(el);
			},
			Clear() {
				this.items.length = 0;
			},
		});

		const makeAccelerators = () => ({
			items: [] as any[],
			get Size() {
				return this.items.length;
			},
			GetAt(i: number) {
				return this.items[i];
			},
			IndexOf(a: any) {
				return this.items.indexOf(a);
			},
			RemoveAt(i: number) {
				this.items.splice(i, 1);
			},
			Append(a: any) {
				this.items.push(a);
			},
			Clear() {
				this.items.length = 0;
			},
		});

		(globalThis as any).Microsoft = {
			UI: {
				Text: { FontWeights: { SemiBold: 600 } },
				Xaml: {
					UIElement: { KeyDownEvent: 'KeyDown' },
					Application: { Current: { Resources: { HasKey: () => false } } },
					CornerRadiusHelper: { FromUniformRadius: (r: number) => ({ r }) },
					ThicknessHelper: {
						FromUniformLength: (n: number) => ({ n }),
						FromLengths: (l: number, t: number, r: number, b: number) => ({ l, t, r, b }),
					},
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
								IsOpen = false;
								XamlRoot: any = null;
								constructor() {
									createdPopups.push(this);
								}
							},
						},
						Grid: class Grid {
							Width = 0;
							Height = 0;
							HorizontalAlignment = 0;
							VerticalAlignment = 0;
							Background: any = null;
							KeyDown: any = null;
							Children = makeChildren();
							KeyboardAccelerators = makeAccelerators();
							_handlers = new Map<string, Set<any>>();
							AddHandler(ev: string, del: any) {
								let set = this._handlers.get(ev);
								if (!set) {
									set = new Set();
									this._handlers.set(ev, set);
								}
								set.add(del);
							}
							RemoveHandler(ev: string, del: any) {
								this._handlers.get(ev)?.delete(del);
							}
						},
						Border: class Border {
							Child: any = null;
							Background: any = null;
						},
						StackPanel: class StackPanel {
							Children = makeChildren();
						},
						TextBlock: class TextBlock {
							Text = '';
						},
						Button: class Button {
							Content: any = null;
							Click: any = null;
						},
					},
				},
			},
		};

		setPrimaryWindow({
			Bounds: { Width: 800, Height: 600 },
			Content: { ActualTheme: 2, XamlRoot: xamlRoot },
		} as any);
	});

	afterEach(() => {
		setPrimaryWindow(null);
		(globalThis as any).Microsoft = prevGlobals.Microsoft;
		(globalThis as any).NSWinRT = prevGlobals.NSWinRT;
	});

	it('resizes overlay with XamlRoot.Changed, ignores handled Escape, dismisses on Escape, and cleans up even on RO_E_CLOSED', async () => {
		const p = confirm({ title: 'Delete?', message: 'Sure?', okButtonText: 'Yes', cancelButtonText: 'No' });
		expect(createdPopups.length).toBe(1);
		const popup = createdPopups[0];
		const overlay = popup.Child;
		expect(overlay.Width).toBe(800);
		expect(overlay.Height).toBe(600);

		// Window resize updates overlay dimensions.
		xamlRoot.Size = { Width: 1280, Height: 720 };
		xamlRoot.Changed(xamlRoot, {});
		expect(overlay.Width).toBe(1280);
		expect(overlay.Height).toBe(720);

		// Escape already handled by an inner control must NOT dismiss the dialog.
		const keyHandler = Array.from(overlay._handlers.get('KeyDown')!)[0] as any;
		keyHandler(overlay, { Key: 27, Handled: true });
		expect(popup.IsOpen).toBe(true);

		// Simulate RO_E_CLOSED on overlay.Children.Clear() during close -> held delegates still cleared!
		overlay.Children.Clear = () => {
			throw new Error('RO_E_CLOSED');
		};

		const keyArgs = { Key: 27, Handled: false };
		keyHandler(overlay, keyArgs);
		expect(keyArgs.Handled).toBe(true);
		expect(await p).toBe(false);

		expect(popup.IsOpen).toBe(false);
		expect(popup.__nsHeldDelegates).toBeNull();
		expect(overlay._handlers.get('KeyDown')?.size ?? 0).toBe(0);
		expect(overlay.KeyboardAccelerators.items.length).toBe(0);

		// Subsequent resize does not touch closed overlay.
		xamlRoot.Size = { Width: 1600, Height: 900 };
		xamlRoot.Changed(xamlRoot, {});
		expect(overlay.Width).toBe(1280);
		expect(overlay.Height).toBe(720);
	});

	it('enforces topmost overlay stack so Escape behind a non-cancelable top dialog cannot dismiss an underlying dialog', async () => {
		const lowerPromise = confirm({ title: 'Lower', okButtonText: 'OK', cancelButtonText: 'Cancel', cancelable: true });
		const upperPromise = alert({ title: 'Blocking', okButtonText: 'Ack', cancelable: false });

		expect(createdPopups.length).toBe(2);
		const lowerOverlay = createdPopups[0].Child;
		const upperPopup = createdPopups[1];
		const upperOverlay = upperPopup.Child;

		expect(upperOverlay._handlers.get('KeyDown')?.size ?? 0).toBe(0);
		expect(upperOverlay.KeyboardAccelerators.items.length).toBe(0);

		// Firing Escape on the lower overlay while the non-cancelable upper dialog is on top must be ignored.
		const lowerKeyHandler = Array.from(lowerOverlay._handlers.get('KeyDown')!)[0] as any;
		const blockedArgs = { Key: 27, Handled: false };
		lowerKeyHandler(lowerOverlay, blockedArgs);
		expect(blockedArgs.Handled).toBe(false);
		expect(createdPopups[0].IsOpen).toBe(true);

		// Click OK button on upper dialog -> removes upper from stack.
		const card = upperOverlay.Children.items[0];
		const stack = card.Child;
		const btnRow = stack.Children.items[stack.Children.items.length - 1];
		const okBtn = btnRow.Children.items[0];
		okBtn.Click();
		await upperPromise;
		expect(okBtn.Click).toBeNull();

		// Now lower dialog is topmost -> Escape dismisses it cleanly!
		const unblockedArgs = { Key: 27, Handled: false };
		lowerKeyHandler(lowerOverlay, unblockedArgs);
		expect(unblockedArgs.Handled).toBe(true);
		expect(await lowerPromise).toBe(false);
	});
});
