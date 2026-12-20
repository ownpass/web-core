import { describe, expect, it } from 'vitest';
import { ApiClient } from '../src/api/client.ts';
import { LoginFlow, LocalDeviceStore } from '../src/auth/login.ts';
import { register } from '../src/auth/register.ts';
import { FakeServer } from '../src/testing/fakeServer.ts';

const memory = (): LocalDeviceStore => {
    const values = new Map<string, string>();

    return new LocalDeviceStore({ getItem: (k) => values.get(k) ?? null, setItem: (k, v) => void values.set(k, v), removeItem: (k) => void values.delete(k) });
};

describe('LoginFlow snapshot', () => {
    it('lets another flow finish a login that stopped at the activation code', async () => {
        const server = new FakeServer();
        const api = new ApiClient(server.fetch);
        const devices = memory();
        await register(api, 'ann@example.com', 'Ann', 'correct horse battery');
        const first = new LoginFlow(api, devices);
        await first.begin('ann@example.com', 'correct horse battery');
        await first.registerDevice('Laptop');
        const snapshot = first.snapshot();
        const second = new LoginFlow(new ApiClient(server.fetch), devices);
        second.restore(snapshot!);

        const step = await second.activate('device-1', server.activationCode);

        expect(step.kind).toBe('done');
    });

    it('has nothing to keep before a login began', () => {
        const flow = new LoginFlow(new ApiClient(new FakeServer().fetch), memory());

        const snapshot = flow.snapshot();

        expect(snapshot).toBeNull();
    });
});
