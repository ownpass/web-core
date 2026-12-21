import { ApiClient } from '../api/client';
import type { Unlocked } from '../auth/login';
import { LocalDeviceStore } from '../auth/login';

/** The one API client and device store of this page, and who is signed in. */
export const api = new ApiClient();
export const devices = new LocalDeviceStore();

export const state: { unlocked: Unlocked | null } = { unlocked: null };
