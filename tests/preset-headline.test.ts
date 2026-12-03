import assert from 'node:assert/strict';
import test from 'node:test';
import { DEFAULT_SETTINGS } from '../src/data.ts';
import { createBackup, readBackup } from '../src/lib/resume-transfer.ts';
import { runChecks } from '../src/lib/ai-check.ts';
import { buildShareDocument } from '../src/lib/share.ts';
import { markTranslationCurrent, setPresetHeadlineTranslation, setProfileTranslation, writeTranslationRow } from '../src/lib/translation-edit.ts';
import { buildTranslationRows } from '../src/lib/translation-rows.ts';
import { isResume } from '../src/lib/validation.ts';
import { createPreset, deletePreset, duplicatePreset, pruneVariants, setPresetHeadline } from '../src/lib/variants-edit.ts';
import { resolveResume, withPresetHeadline } from '../src/lib/variants.ts';
import type { Resume } from '../src/types.ts';

function resume(): Resume {
  return {
    title: 'Fixture',
    profile: { name: 'Ada Example', email: '', phone: '', website: '', city: '', birthday: '', status: '', headline: 'Software engineer', avatar: '' },
    sections: [],
    variants: {
      v: 1, sourceLocale: 'en',
      presets: [{ id: 'backend', name: 'Backend', headline: 'Backend engineer', items: {} }, { id: 'plain', name: 'Plain', items: {} }],
      translations: { fr: { profile: { headline: 'Ingénieur logiciel' }, presetHeadlines: { backend: 'Ingénieur backend' } } },
    },
  };
}
const headline = (doc: Resume, presetId?: string, locale?: string) => resolveResume(doc, { presetId, locale }).resume.profile.headline;
const missingRoles = (doc: Resume, presetId?: string) => resolveResume(doc, { presetId, locale: 'fr' }).missing.filter(entry => entry.field === 'headline');

test('a preset with its own target role shows it, the others show the profile one', () => {
  const doc = resume();
  assert.equal(headline(doc, 'backend'), 'Backend engineer');
  assert.equal(headline(doc, 'plain'), 'Software engineer');
  assert.equal(headline(doc), 'Software engineer');
  assert.equal(doc.profile.headline, 'Software engineer', 'resolving never writes back');
});

test('a preset can name a target role when the profile has none', () => {
  const doc = resume();
  doc.profile.headline = '';
  assert.equal(headline(doc, 'backend'), 'Backend engineer');
  assert.equal(headline(doc), '');
});

test('a blank target role in a preset means the profile one', () => {
  const doc = resume();
  doc.variants!.presets[0].headline = '   ';
  assert.equal(headline(doc, 'backend'), 'Software engineer');
});

test('each target role has its own translation', () => {
  const doc = resume();
  assert.equal(headline(doc, 'backend', 'fr'), 'Ingénieur backend');
  assert.equal(headline(doc, 'plain', 'fr'), 'Ingénieur logiciel');
  assert.deepEqual(missingRoles(doc, 'backend'), []);
});

test("an untranslated preset role shows its source text, never the translation of the profile's other job", () => {
  const doc = resume();
  delete doc.variants!.translations.fr.presetHeadlines;
  assert.equal(headline(doc, 'backend', 'fr'), 'Backend engineer');
  assert.deepEqual(missingRoles(doc, 'backend'), [{ scope: 'profile', field: 'headline', presetId: 'backend' }]);
  assert.deepEqual(missingRoles(doc), [], 'it is not missing when the preset is not shown');
});

test('setting and clearing the target role of a preset', () => {
  const doc = resume();
  setPresetHeadline(doc, 'plain', 'Data engineer');
  assert.equal(headline(doc, 'plain'), 'Data engineer');
  setPresetHeadline(doc, 'plain', '  ');
  assert.equal(doc.variants!.presets[1].headline, undefined);
  assert.equal(headline(doc, 'plain'), 'Software engineer');
  setPresetHeadline(doc, 'unknown', 'Ignored');
  assert.ok(isResume(doc));
});

test('clearing then retyping a role keeps its translation', () => {
  const doc = resume();
  setPresetHeadline(doc, 'backend', '');
  setPresetHeadline(doc, 'backend', 'Backend engineer');
  assert.equal(headline(doc, 'backend', 'fr'), 'Ingénieur backend');
});

test('the translation panel lists the preset roles after the profile one, and reports them', () => {
  const doc = resume();
  delete doc.variants!.translations.fr.presetHeadlines;
  doc.profile.city = 'London';
  const rows = buildTranslationRows(doc, 'fr').filter(row => row.scope === 'profile');
  assert.equal(rows.at(-1)!.key, 'profile:city', 'the preset roles come before the other profile texts');
  assert.deepEqual(rows.slice(0, -1).map(row => [row.key, row.source, row.translated, row.missing, row.presetId]), [
    ['profile:headline', 'Software engineer', 'Ingénieur logiciel', false, undefined],
    ['profile:headline:preset:backend', 'Backend engineer', '', true, 'backend'],
  ]);
});

test('a preset role is listed for translation even when the profile has none', () => {
  const doc = resume();
  doc.profile.headline = '';
  assert.deepEqual(buildTranslationRows(doc, 'fr').map(row => row.key), ['profile:headline:preset:backend']);
});

test("writing a preset role's row leaves the profile translation alone, and follows later source edits", () => {
  const doc = resume();
  const row = () => buildTranslationRows(doc, 'fr').find(candidate => candidate.presetId === 'backend')!;
  writeTranslationRow(doc, 'fr', row(), 'Développeur backend', true);
  assert.equal(doc.variants!.translations.fr.profile!.headline, 'Ingénieur logiciel');
  assert.deepEqual([row().translated, row().machine, row().stale], ['Développeur backend', true, false]);
  setPresetHeadline(doc, 'backend', 'Platform engineer');
  assert.equal(row().stale, true);
  markTranslationCurrent(doc, 'fr', row(), row().source);
  assert.equal(row().stale, false);
  writeTranslationRow(doc, 'fr', row(), '', false);
  assert.equal(doc.variants!.translations.fr.presetHeadlines, undefined);
  assert.equal(doc.variants!.translations.fr.presetHeadlineSources, undefined);
});

test("writing the profile role's row leaves the preset translations alone", () => {
  const doc = resume();
  writeTranslationRow(doc, 'fr', buildTranslationRows(doc, 'fr').find(row => row.key === 'profile:headline')!, 'Développeur', false);
  setProfileTranslation(doc, 'fr', 'headline', 'Développeuse');
  assert.equal(headline(doc, 'backend', 'fr'), 'Ingénieur backend');
});

test('no translation is stored for a preset that does not exist', () => {
  const doc = resume();
  setPresetHeadlineTranslation(doc, 'de', 'unknown', 'x');
  setPresetHeadlineTranslation(doc, 'de', '__proto__', 'x');
  assert.equal(doc.variants!.translations.de, undefined);
});

test('duplicating a preset copies its role and translations; deleting one removes them', () => {
  const doc = resume();
  duplicatePreset(doc, 'backend', 'Copy', 'copy');
  assert.equal(headline(doc, 'copy', 'fr'), 'Ingénieur backend');
  deletePreset(doc, 'backend');
  assert.deepEqual(doc.variants!.translations.fr.presetHeadlines, { copy: 'Ingénieur backend' });
  deletePreset(doc, 'copy');
  assert.equal(doc.variants!.translations.fr.presetHeadlines, undefined);
  createPreset(doc, 'New', 'new');
  assert.equal(headline(doc, 'new', 'fr'), 'Ingénieur logiciel');
});

test('pruning drops the translations of unknown presets only', () => {
  const doc = resume();
  doc.variants!.translations.fr.presetHeadlines!.gone = 'x';
  pruneVariants(doc);
  assert.deepEqual(doc.variants!.translations.fr.presetHeadlines, { backend: 'Ingénieur backend' });
});

test('a workspace backup keeps the preset roles, their translations and fingerprints', () => {
  const doc = resume();
  setPresetHeadlineTranslation(doc, 'fr', 'backend', 'Ingénieur backend', 'Backend engineer');
  const [restored] = readBackup(createBackup([{ resume: doc, settings: { ...DEFAULT_SETTINGS } }]));
  assert.equal(headline(restored.resume, 'backend'), 'Backend engineer');
  assert.equal(headline(restored.resume, 'backend', 'fr'), 'Ingénieur backend');
  assert.deepEqual(restored.resume.variants!.translations.fr.presetHeadlineSources, doc.variants!.translations.fr.presetHeadlineSources);
});

test('a shared link of a preset carries its role and no other', () => {
  const shared = JSON.stringify(buildShareDocument(resolveResume(resume(), { presetId: 'backend' }).resume, DEFAULT_SETTINGS));
  assert.match(shared, /Backend engineer/);
  assert.doesNotMatch(shared, /Software engineer|Ingénieur/);
});

test('malformed preset roles are rejected', () => {
  const broken: unknown[] = [
    { ...resume(), variants: { v: 1, sourceLocale: 'en', presets: [{ id: 'a', name: 'A', headline: 3, items: {} }], translations: {} } },
    { ...resume(), variants: { v: 1, sourceLocale: 'en', presets: [], translations: { fr: { presetHeadlines: { a: 3 } } } } },
    { ...resume(), variants: { v: 1, sourceLocale: 'en', presets: [], translations: { fr: { presetHeadlineSources: { a: 'x'.repeat(65) } } } } },
  ];
  for (const value of broken) assert.equal(isResume(value), false);
  assert.ok(isResume(resume()));
});

test("the editor's own tools read the role of the active preset, in the source language", () => {
  const doc = resume();
  assert.equal(withPresetHeadline(doc, 'backend').profile.headline, 'Backend engineer');
  assert.equal(doc.profile.headline, 'Software engineer', 'the stored resume is not touched');
  for (const presetId of ['plain', 'unknown', null, undefined]) assert.equal(withPresetHeadline(doc, presetId), doc);
});

test('the check no longer asks for a target role that the active preset provides', () => {
  const doc = resume();
  doc.profile.headline = '';
  const asksForRole = (value: Resume) => JSON.stringify(runChecks(value)).includes('Add a target role');
  assert.equal(asksForRole(withPresetHeadline(doc, null)), true);
  assert.equal(asksForRole(withPresetHeadline(doc, 'plain')), true);
  assert.equal(asksForRole(withPresetHeadline(doc, 'backend')), false);
});
