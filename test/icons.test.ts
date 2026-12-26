import { describe, expect, it } from 'vitest';
import { ApiClient } from '../src/api/client.ts';
import { iconDomain, SiteIcons } from '../src/vault/icons.ts';

/** A server that records which domains it was asked about. */
function server(enabled: boolean, websiteIcons = true) {
    const asked: string[] = [];
    const api = new ApiClient(async (url, init) => {
        if (String(url).endsWith('/v1/server')) return Response.json({ icons: enabled });
        if (String(url).endsWith('/v1/account')) return Response.json({ websiteIcons });
        asked.push((JSON.parse(String(init?.body)) as { domain: string }).domain);

        return Response.json({ icon: { type: 'image/png', data: 'aWNvbg==' } });
    });

    return { api, asked };
}

describe('iconDomain', () => {
    it.each([
        ['https://Accounts.Example.com:8443/login?next=%2F', 'accounts.example.com'],
        ['example.com/login', 'example.com'],
    ])('gives only the host of %s', (value, domain) => {
        const result = iconDomain(value);

        expect(result).toBe(domain);
    });

    it.each(['', 'http://192.168.1.1', 'http://router', 'not an address', 'ftp://example.com'])('gives nothing for "%s"', (value) => {
        const result = iconDomain(value);

        expect(result).toBeNull();
    });
});

describe('SiteIcons.load', () => {
    it('asks once for two addresses of one domain', async () => {
        // Arrange
        const { api, asked } = server(true);
        const icons = new SiteIcons(api);

        // Act
        const found = await Promise.all([icons.load('https://example.com/a'), icons.load('example.com/b')]);

        // Assert
        expect(found).toEqual(['data:image/png;base64,aWNvbg==', 'data:image/png;base64,aWNvbg==']);
        expect(asked).toEqual(['example.com']);
    });

    it('tells the server nothing when it does no icons', async () => {
        const { api, asked } = server(false);

        const found = await new SiteIcons(api).load('https://example.com');

        expect(found).toBeNull();
        expect(asked).toEqual([]);
    });

    it('tells the server nothing when the account turned icons off', async () => {
        // Arrange
        const { api, asked } = server(true, false);
        const icons = new SiteIcons(api);

        // Act
        const found = await icons.load('https://example.com');

        // Assert
        expect(found).toBeNull();
        expect(asked).toEqual([]);
    });

    it('gets through more domains than it asks at once', async () => {
        const { api, asked } = server(true);
        const icons = new SiteIcons(api);

        await Promise.all(Array.from({ length: 11 }, (_, i) => icons.load(`site${i}.com`)));

        expect(asked).toHaveLength(11);
    });
});
