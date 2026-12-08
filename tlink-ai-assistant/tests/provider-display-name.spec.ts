import { ProviderConfigUtils } from '../src/types/provider.types';

describe('the Self-hosted AI provider name', () => {
    const name = (displayName: string | undefined) => ProviderConfigUtils.fillDefaults({ name: 'tabby', displayName }, 'tabby').displayName;

    it('replaces the old default name "Tabby", saved in existing settings', () => {
        expect(name('Tabby')).toBe('Self-hosted AI');
        expect(name('Tabby (Self-hosted)')).toBe('Self-hosted AI');
        expect(name('Tabby · Qwen2-1.5B-Instruct')).toBe('Self-hosted AI · Qwen2-1.5B-Instruct');
        expect(name(undefined)).toBe('Self-hosted AI');
    });

    it('keeps a name the user made up', () => {
        expect(name('Tabby on the GPU box')).toBe('Tabby on the GPU box');
        expect(name('Team server')).toBe('Team server');
    });
});
