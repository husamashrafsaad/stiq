/**
 * Anonymous comments public API (PLAN.md §3.6 / Step 18).
 */
export {generateEphemeral, buildAnonymousComment, type Ephemeral} from './ephemeral';
export {
  signAttribution,
  authorFromAttribution,
  buildAttribution,
  KIND_COMMENT_ATTRIBUTION,
  type AttributionSigner,
} from './attribution';
export {encryptToMods, decryptFromMod, type ModAttribution} from './modcrypto';
export {createAnonymousComment, revealAuthor, publicAuthor, TAG_MOD_ATTR} from './comment';
