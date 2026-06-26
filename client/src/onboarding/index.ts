/**
 * Onboarding public API — anonymous, unlinkable membership (PLAN.md §3.3 / Step 6).
 */
export {
  encodeCommunity,
  parseCommunity,
  COMMUNITY_PREFIX,
  COMMUNITY_VERSION,
  type Community,
  type CommunityResult,
} from './community';
export {
  encodeJoinCode,
  parseJoinCode,
  isInviteCode,
  INVITE_RE,
  JOIN_PREFIX,
  JOIN_VERSION,
  type JoinCode,
  type JoinResult,
} from './join';
export {
  type BlindRsaClient,
  type BlindResult,
  MockBlindRsa,
} from './blindrsa';
export {
  Enrollment,
  encodeIssuanceResponse,
  KIND_MEMBERSHIP_BINDING,
  TOKEN_BYTES,
  type Credential,
  type Session,
  type CompleteResult,
} from './enrollment';
export {
  runCredentialExchange,
  KIND_ENROLL_REQUEST,
  KIND_ENROLL_RESPONSE,
  type ExchangeResult,
  type ExchangeOptions,
} from './exchange';
export {SessionManager} from './session';
