/**
 * App lock public API (PLAN.md §3.5 / Step 10). The duress PIN classification is wired to
 * the actual wipe in Step 11.
 */
export {AutoLock, type LockState} from './autolock';
export {PinVault, webcryptoSha256, type PinVerifyResult, type HashFn} from './pin';
export {performDuressWipe, type DuressTargets} from './duress';
export {LockController, type UnlockOutcome} from './controller';
