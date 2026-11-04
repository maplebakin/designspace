import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearMocks, mockIPC, mockWindows } from '@tauri-apps/api/mocks';
import { emit } from '@tauri-apps/api/event';
import { Window as TauriWindow } from '@tauri-apps/api/window';
import capabilities from '../src-tauri/capabilities/default.json';
import { UnifiedEditorShell } from '../src/editor/session/UnifiedEditorChrome';
import type { ProjectSessionCommands } from '../src/editor/session/projectSession';

describe('native window close with the packaged permissions', () => {
  const invoked: string[] = [];
  let dirty = false;
  const download = vi.fn();
  const notify = vi.fn();

  beforeEach(() => {
    dirty = false;
    invoked.length = 0;
    mockIPC(async (command) => {
      const permission = {
        'plugin:window|close': 'core:window:allow-close',
        'plugin:window|destroy': 'core:window:allow-destroy',
      }[command];
      if (!permission) throw new Error(`Unexpected native command: ${command}`);
      // Exercise the real SDK command sequence against the permissions that
      // ship with the main window, rather than mocking close as always allowed.
      expect(capabilities.windows).toContain('main');
      expect(capabilities.permissions).toContain(permission);
      invoked.push(command);
      if (command === 'plugin:window|close') await emit('tauri://close-requested');
    }, { shouldMockEvents: true });
    mockWindows('main');
  });

  afterEach(() => {
    cleanup();
    clearMocks();
    vi.restoreAllMocks();
    download.mockReset();
    notify.mockReset();
    delete (window as Window & { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__;
  });

  const openEditor = async () => {
    const listen = vi.spyOn(TauriWindow.prototype, 'listen');
    const commands = {
      isDirty: () => dirty,
      download,
      notify,
    } as unknown as ProjectSessionCommands;
    render(React.createElement(UnifiedEditorShell, {
      session: null,
      commands,
      zoom: 1,
      children: React.createElement('div', null, 'Editor'),
    }));
    await waitFor(() => expect(listen).toHaveBeenCalled());
    await listen.mock.results[0].value;
  };

  const requestClose = async () => {
    await act(async () => { await emit('tauri://close-requested'); });
  };

  it('allows the SDK to finish an X-button close for a clean project', async () => {
    await openEditor();
    await requestClose();
    await waitFor(() => expect(invoked).toEqual(['plugin:window|destroy']));
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('keeps a dirty project open when closing is cancelled', async () => {
    dirty = true;
    await openEditor();
    await requestClose();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel', exact: true }));
    expect(invoked).toEqual([]);
    expect(dirty).toBe(true);
  });

  it('closes after an explicit discard without reopening the unsaved dialog', async () => {
    dirty = true;
    await openEditor();
    await requestClose();
    fireEvent.click(screen.getByRole('button', { name: "Don't Save", exact: true }));
    await waitFor(() => expect(invoked).toEqual([
      'plugin:window|close', 'plugin:window|destroy',
    ]));
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('keeps the window open if the save dialog is cancelled', async () => {
    dirty = true;
    download.mockResolvedValue({ status: 'save-cancelled' });
    await openEditor();
    await requestClose();
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Save', exact: true }));
    await waitFor(() => expect(download).toHaveBeenCalledOnce());
    expect(invoked).toEqual([]);
    expect(screen.getByRole('dialog')).not.toBeNull();
  });

  it('closes after a confirmed native save', async () => {
    dirty = true;
    download.mockImplementation(async () => {
      dirty = false;
      return { status: 'native-save-confirmed', canClearDirty: true, superseded: false };
    });
    await openEditor();
    await requestClose();
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Save', exact: true }));
    await waitFor(() => expect(invoked).toEqual([
      'plugin:window|close', 'plugin:window|destroy',
    ]));
  });
});
