import { fresh, mustGet } from '../core';
import { def } from '../writes';
import { IFU } from './events';
import { editOwnProfile, profileFields } from '../profileEdit';

def('me.updateProfile', 'me:write', 'עריכת הפרטים, התמונה והעדפות הפרופיל שלי', { ...profileFields, ifUpdatedAt: IFU }, async (c) => {
  const profile = await mustGet(c.fs, 'users', c.me.uid, c.tx, 'profile');
  fresh(profile, c.input.ifUpdatedAt);
  return editOwnProfile(c.fs, profile, c.tx, c.input);
});
