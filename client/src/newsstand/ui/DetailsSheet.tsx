/**
 * Details sheet — the swipe-up sheet of the Stiq Newsstand stand (design_handoff_newsstand README §4).
 *
 * Presentational only: it renders the frosted sheet contents for the current letter and reports user
 * intent through callbacks. It owns no gesture/selection state — the parent decides which letter is
 * shown (via `slot`), how it slides in, and what filing/navigation actually does.
 *
 * The single "File this letter away" button is the ONLY control that files a letter from the reading
 * view (README §4: "there is no archive control inside the reading view"). RN has no real backdrop
 * blur without a native lib, so the frost is approximated with the translucent sheet background — no
 * new dependency. All strings render as plain <Text>; nothing here is an HTML/injection surface.
 */
import React from 'react';
import {Modal, Pressable, ScrollView, StyleSheet, Text, View} from 'react-native';
import type {Issue, Publication} from '../types';
import {FONT, RADIUS, T} from './tokens';

export interface DetailsSheetProps {
  /** Current stand slot; `null` renders nothing (the parent unmounts the sheet). */
  slot: {publication: Publication; issue: Issue} | null;
  /** 1-based N in "letter N of M". */
  letterIndex: number;
  /** M in "letter N of M". */
  letterTotal: number;
  /** Relay count for the "via N relays" meta segment. */
  relayCount: number;
  /** Count for the "Archive · N ›" footer link. */
  archiveCount: number;
  /** Files the shown letter. Fired after `onClose` from the "File this letter away" button. */
  onFile: (issueId: string) => void;
  /** Dismiss the sheet (tap the dim backdrop, or as part of filing). */
  onClose: () => void;
  /** Open the Subscriptions view. */
  onManageSubscriptions: () => void;
  /** Open the Archive view. */
  onOpenArchive: () => void;
}

// Fixed month table + UTC getters: no locale surprises, a letter's date reads the same everywhere.
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** Format a unix-seconds timestamp as e.g. "8 Jul 2026". */
function formatDate(unixSeconds: number): string {
  const d = new Date(unixSeconds * 1000);
  return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()] ?? ''} ${d.getUTCFullYear()}`;
}

export function DetailsSheet(props: DetailsSheetProps): React.JSX.Element {
  const {slot, letterIndex, letterTotal, relayCount, archiveCount, onFile, onClose, onManageSubscriptions, onOpenArchive} = props;

  // The Modal is ALWAYS mounted and shown by toggling `visible` — a mount-to-show Modal
  // ({cond && <Modal visible>}) silently fails to appear on Android RN 0.76 (audit M5; the same
  // stiq-log-detailsheet-modal-not-showing fix). The sheet body renders only when a slot is present.
  // Prototype sheetHTML: `{transportChip(issuer)}` renders "🧅 onion" / "🌐 clearnet" (with the word).
  const onion = !!slot && (slot.issue.transport === 'onion' || slot.issue.transport === 'both');
  const transportChip = onion ? '🧅 onion' : '🌐 clearnet';
  // Prototype relay descriptor: onion issuers read "via N relays · obfs4"; clearnet "via N relays".
  const relayLine = (relayCount === 1 ? 'via 1 relay' : `via ${relayCount} relays`) + (onion ? ' · obfs4' : '');
  const shortNpub = slot ? `${slot.issue.issuer.slice(0, 8)}…${slot.issue.issuer.slice(-4)}` : '';
  // aboutFor(iss) = iss.about || [dek] — the "From {name}" block ALWAYS shows at least one paragraph.
  const aboutParas = slot ? (slot.issue.about && slot.issue.about.length > 0 ? slot.issue.about : slot.issue.dek ? [slot.issue.dek] : []) : [];

  return (
    <Modal visible={!!slot} transparent animationType="slide" statusBarTranslucent onRequestClose={onClose}>
      <View style={styles.root}>
        <Pressable style={styles.backdrop} onPress={onClose} accessibilityRole="button" accessibilityLabel="Close details" />
        {slot && (
          <View style={styles.sheet}>
            <View style={styles.grab} />
            <ScrollView style={styles.scroll} showsVerticalScrollIndicator={false}>
              <View style={styles.orgRow}>
                <Text style={styles.org} numberOfLines={1}>{slot.publication.name}</Text>
                <Text style={styles.pos}>letter {letterIndex} of {letterTotal}</Text>
              </View>

              <Text style={styles.title}>{slot.issue.title}</Text>

              {/* sheetHTML meta: faint `·` dots between segments; the transport·relay join is a plain dot. */}
              <Text style={styles.meta}>
                {slot.issue.label}
                <Text style={styles.dot}> · </Text>
                {formatDate(slot.issue.publishedAt)}
                <Text style={styles.dot}> · </Text>
                {transportChip} · {relayLine}
                <Text style={styles.dot}> · </Text>
                {slot.issue.tag ?? ''}
                <Text style={styles.dot}> · </Text>
                <Text style={styles.ok}>✓</Text>
                {' '}
                <Text style={styles.mono}>{shortNpub}</Text>
              </Text>

              {aboutParas.length > 0 && (
                <View style={styles.about}>
                  <Text style={styles.aboutLbl}>From {slot.publication.name}</Text>
                  {aboutParas.map((para, i) => (
                    <Text key={i} style={[styles.aboutP, i > 0 && styles.aboutPGap]}>{para}</Text>
                  ))}
                </View>
              )}

              <Pressable
                style={styles.fileBtn}
                onPress={() => {
                  onClose();
                  onFile(slot.issue.id);
                }}
                accessibilityRole="button"
                accessibilityLabel="File this letter away">
                <Text style={styles.fileTxt}>File this letter away</Text>
              </Pressable>

              <View style={styles.foot}>
                <Pressable onPress={onManageSubscriptions} accessibilityRole="button">
                  <Text style={styles.footLink}>Manage subscriptions</Text>
                </Pressable>
                <Pressable onPress={onOpenArchive} accessibilityRole="button">
                  <Text style={styles.footLink}>Archive · {archiveCount} ›</Text>
                </Pressable>
              </View>
            </ScrollView>
          </View>
        )}
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  root: {flex: 1, justifyContent: 'flex-end'},
  backdrop: {...StyleSheet.absoluteFillObject, backgroundColor: 'rgba(0,0,0,0.45)'},
  sheet: {
    maxHeight: '88%',
    backgroundColor: 'rgba(15,15,20,0.92)',
    borderTopLeftRadius: RADIUS.sheet,
    borderTopRightRadius: RADIUS.sheet,
    borderTopWidth: 1,
    borderTopColor: 'rgba(255,255,255,0.14)',
    paddingTop: 10,
    paddingHorizontal: 22,
    paddingBottom: 22,
  },
  grab: {width: 38, height: 4.5, borderRadius: 3, backgroundColor: 'rgba(255,255,255,0.35)', alignSelf: 'center', marginBottom: 16},
  scroll: {flexShrink: 1},
  orgRow: {flexDirection: 'row', justifyContent: 'space-between', alignItems: 'baseline'},
  // .sh-org has no font-family in the prototype → default UI sans, 700.
  org: {flexShrink: 1, fontSize: 11, fontWeight: '700', letterSpacing: 2, textTransform: 'uppercase', color: T.textDim},
  pos: {marginLeft: 8, fontSize: 11, color: T.textFaint},
  title: {fontFamily: FONT.serif, fontSize: 21, fontWeight: '700', color: '#ffffff', marginTop: 5},
  meta: {marginTop: 9, fontSize: 11.5, lineHeight: 20, color: T.textDim},
  dot: {color: T.textFaint},
  ok: {color: T.success, fontWeight: '600'},
  mono: {fontFamily: FONT.mono, fontSize: 10.5},
  about: {marginTop: 13, paddingTop: 13, borderTopWidth: 1, borderTopColor: 'rgba(255,255,255,0.09)'},
  aboutLbl: {fontSize: 10, fontWeight: '700', letterSpacing: 1.6, textTransform: 'uppercase', color: T.textFaint, marginBottom: 7},
  aboutP: {fontFamily: FONT.serif, fontSize: 13.5, lineHeight: 22, color: '#d9d6cf'},
  aboutPGap: {marginTop: 8},
  fileBtn: {
    marginTop: 16,
    padding: 12,
    borderRadius: RADIUS.pill,
    alignItems: 'center',
    backgroundColor: 'rgba(255,255,255,0.08)',
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.18)',
  },
  fileTxt: {fontSize: 13, fontWeight: '600', color: '#ffffff'},
  foot: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginTop: 16,
    paddingTop: 13,
    borderTopWidth: 1,
    borderTopColor: 'rgba(255,255,255,0.09)',
  },
  footLink: {fontSize: 11.5, fontWeight: '600', color: T.textDim},
});
