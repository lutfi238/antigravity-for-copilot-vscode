import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import * as vscode from 'vscode';
import { ImageArtifactStore, imageReferenceMarkdown, missingImagePreviews } from '../src/imageArtifacts';
import { createImageToolResult } from '../src/imageGeneration';

const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const image = { data: PNG, mimeType: 'image/png' };
const temporary: string[] = [];

async function storage() {
	const root = await fs.mkdtemp(path.join(os.tmpdir(), 'antigravity-preview-'));
	temporary.push(root);
	return { root, store: new ImageArtifactStore(path.join(root, 'space (parent) # ü')) };
}

afterEach(async () => {
	await Promise.all(temporary.splice(0).map((root) => fs.rm(root, { recursive: true, force: true })));
});

describe('generated image references', () => {
	it('persists exact raster bytes with encoded local URLs and keeps all images', async () => {
		const { store, root } = await storage();
		const refs = await store.save([image, image]);
		expect(refs).toHaveLength(2);
		expect(refs[0].uri).not.toBe(refs[1].uri);
		for (const ref of refs) {
			expect(ref.uri).toMatch(/^file:\/\/\//);
			expect(ref.uri).not.toMatch(/[\s()]/);
			expect(ref.uri).toContain('%23');
			expect(Buffer.from(await fs.readFile(fileURLToPath(ref.uri)))).toEqual(Buffer.from(PNG));
			expect(path.relative(root, fileURLToPath(ref.uri)).startsWith('..')).toBe(false);
		}
		const rendered = refs.map(imageReferenceMarkdown).join('\n\n');
		expect(store.findInText(rendered)).toEqual(refs);
		expect(store.findInText('file:///private/secret.png')).toEqual([]);
	});

	it('rejects non-raster data and mismatched MIME before writing anything', async () => {
		const { store } = await storage();
		await expect(store.save([{ data: Buffer.from('<svg/>'), mimeType: 'image/svg+xml' }])).rejects.toThrow('raster');
		await expect(store.save([{ data: PNG, mimeType: 'image/jpeg' }])).rejects.toThrow('raster');
		await expect(store.save([])).rejects.toThrow('count');
		await expect(store.save(Array(5).fill(image))).rejects.toThrow('count');
	});

	it('rejects a redirected artifact directory without touching its target', async () => {
		const { root } = await storage();
		const target = path.join(root, 'outside');
		const home = path.join(root, 'storage');
		await fs.mkdir(target);
		await fs.mkdir(home);
		await fs.symlink(target, path.join(home, 'generated-images'), process.platform === 'win32' ? 'junction' : 'dir');
		await expect(new ImageArtifactStore(home).save([image])).rejects.toThrow('redirect');
		expect(await fs.readdir(target)).toEqual([]);
	});

	it('returns bytes plus actionable image Markdown without leaking unverified paths', async () => {
		const { store } = await storage();
		const refs = await store.save([image]);
		const result = createImageToolResult(
			{ images: [image], response: 'unverified path: file:///private/unrelated.png' },
			refs,
		);
		expect(result.content[1]).toBeInstanceOf(vscode.LanguageModelDataPart);
		const text = (result.content[0] as vscode.LanguageModelTextPart).value;
		expect(text).toContain(`![Generated image 1](${refs[0].uri})`);
		expect(text).toContain(`[Open image 1](${refs[0].uri})`);
		expect(text).not.toContain('unrelated');
		expect(text).not.toContain(Buffer.from(PNG).toString('base64'));
	});

	it('keeps successful image output usable without a saved preview link', () => {
		const result = createImageToolResult({ images: [image] });
		expect(result.content[1]).toBeInstanceOf(vscode.LanguageModelDataPart);
		expect((result.content[0] as vscode.LanguageModelTextPart).value).toContain('could not be saved');
	});

	it('does not duplicate an existing image embed, but adds one when the answer has only a link', async () => {
		const { store } = await storage();
		const refs = await store.save([image, image]);
		expect(missingImagePreviews(refs, refs.map(imageReferenceMarkdown).join('\n'))).toBe('');
		expect(missingImagePreviews([refs[0]], `[Open](${refs[0].uri})`)).toContain('![Generated image');
		expect(missingImagePreviews([refs[0]], `![Test](<${refs[0].uri}>)`)).toBe('');
	});
});
