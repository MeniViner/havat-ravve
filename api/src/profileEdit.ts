import type { Doc, Firestore } from './firestore';
import { forbidden, nextUpdatedAt } from './core';
import { autoId, realDate } from './util';
import { invalid } from './http';
import { storedPhoto } from './v2/taskutil';
import { en, opt, str } from './writes';
import type { Param } from './catalog';

export const profileFields: Record<string, Param> = {
  displayName: str(80, 'שם', false, 1), phone: str(25, 'טלפון'), town: str(60, 'יישוב'),
  birthYear: { type: 'int', min: 1900, max: 9999, he: 'שנת לידה' },
  receipt: en(['email', 'whatsapp'], 'קבלת אישורים'),
  questionId: opt('מזהה שאלת הרשמה'), answer: str(500, 'תשובה לשאלה'),
  photoSource: en(['custom', 'google', 'none'], 'מקור תמונת הפרופיל'), photoUrl: str(300, 'קישור לתמונה שהועלתה עבור החשבון'),
};
type Field = {id: string; type: string; label: string; options?: string[]};
export async function editOwnProfile(fs: Firestore, profile: Doc, tx: string, input: Record<string, unknown>) {
  if (profile.data.status !== 'active') throw forbidden('active account required');
  const p = profile.data;
  const fields = { ...(p.fields as Record<string, string> || {}) };
  const patch: Record<string, unknown> = {};
  for (const key of ['displayName', 'phone', 'town', 'photoSource']) if (input[key] != null) patch[key] = input[key];
  if (input.birthYear != null || input.questionId != null || input.answer != null) {
    const settings = await fs.get('settings', 'app', tx);
    const questions = (settings?.data.registrationFields || []) as Field[];
    const birth = (q: Field) => q.type === 'date' && (/לידה/.test(q.label) || /^(birthdate|dob)$/i.test(q.id));
    if (input.birthYear != null) {
      if (Number(input.birthYear) > new Date().getUTCFullYear()) throw invalid('birthYear', 'birth year must not be in the future');
      patch.birthYear = input.birthYear;
      if (p.birthDate) patch.birthDate = '';
      for (const q of questions.filter(birth)) delete fields[q.id];
      patch.fields = fields;
    }
    if (input.questionId != null || input.answer != null) {
      const q = questions.find(f => f.id === input.questionId && !birth(f) && f.id !== 'receiptPreference');
      if (!q || typeof input.answer !== 'string') throw invalid('questionId', 'provide a registered question and its answer');
      if (input.answer && q.type === 'choice' && !q.options?.includes(input.answer)) throw invalid('answer', 'unknown choice');
      if (input.answer && q.type === 'date' && !realDate(input.answer)) throw invalid('answer', 'expected YYYY-MM-DD');
      fields[q.id] = input.answer;
      patch.fields = fields;
    }
  }
  if (input.receipt != null) { fields.receiptPreference = String(input.receipt); patch.fields = fields; }
  if (input.photoUrl != null) {
    const url = storedPhoto('photoUrl', input.photoUrl);
    if (!url.includes('/v1/files/avatar/' + profile.id + '/') || (input.photoSource != null && input.photoSource !== 'custom'))
      throw invalid('photoUrl', 'expected the current account’s custom avatar');
    patch.photo = url;
    patch.photoSource = 'custom';
  }
  if (!Object.keys(patch).length) throw invalid('profile', 'provide at least one profile field');
  const at = nextUpdatedAt(p.updatedAt);
  const photoOnly = Object.keys(patch).every(key => key === 'photo' || key === 'photoSource');
  const writes = [fs.patch('users', profile.id, { ...patch, updatedAt: at }, profile.updateTime),
    fs.create('account_activity', autoId(), { uid: profile.id, action: photoOnly ? 'photo_updated' : 'profile_updated', at })];
  return { writes, refs: [], data: { updatedAt: at } };
}
