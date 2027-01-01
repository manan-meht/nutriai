import { useEffect, useRef, useState } from 'react';
import { Modal, Pressable, StyleSheet } from 'react-native';
import { Image } from 'expo-image';

import { GM } from '@/constants/guidance-theme';

import { useGuidanceRefresh } from './use-guidance';

// A meal's photo in Guidance: a thumbnail beside what was in the meal, and
// the full photo on a tap. Mirrors the web's MealPhoto.tsx.

/** Photo links last an hour (the web's view.ts). Past this, ask for new ones. */
const LINKS_FRESH_MS = 50 * 60 * 1000;

/**
 * Refetches Guidance when meals are about to be shown from a screen that
 * has sat open too long for its photo links to still work.
 *
 * `showing` is 0 while the meals are hidden, and changes when more of them
 * are revealed. It asks once per reveal, so a phone whose clock is wrong
 * can't make it refetch over and over.
 */
export function useFreshPhotoLinks(showing: number, generatedAt: string) {
  const refresh = useGuidanceRefresh();
  const askedFor = useRef(0);
  useEffect(() => {
    if (showing === 0) {
      askedFor.current = 0;
      return;
    }
    if (askedFor.current === showing || Date.now() - Date.parse(generatedAt) < LINKS_FRESH_MS) return;
    askedFor.current = showing;
    refresh();
  }, [showing, generatedAt, refresh]);
}

export function MealPhoto({ url, mealId, label }: { url?: string | null; mealId: string; label: string }) {
  const [open, setOpen] = useState(false);
  // By link rather than a plain flag, so a new link gets its own try.
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  if (!url || failedUrl === url) return null;
  // Every refetch signs a new link to the same photo, so it's cached by meal.
  const source = { uri: url, cacheKey: `meal-photo-${mealId}` };
  return (
    <>
      <Pressable
        accessibilityRole="imagebutton"
        accessibilityLabel={`${label} photo`}
        accessibilityHint="Opens the photo full size"
        onPress={() => setOpen(true)}
        style={({ pressed }) => [styles.thumb, pressed && { opacity: 0.8 }]}
      >
        <Image source={source} style={styles.fill} contentFit="cover" alt="" onError={() => setFailedUrl(url)} />
      </Pressable>
      <Modal visible={open} transparent animationType="fade" onRequestClose={() => setOpen(false)}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`Close the ${label.toLowerCase()} photo`}
          onPress={() => setOpen(false)}
          style={styles.backdrop}
        >
          <Image source={source} style={styles.full} contentFit="contain" alt={`${label} photo`} />
        </Pressable>
      </Modal>
    </>
  );
}

const styles = StyleSheet.create({
  thumb: { width: 72, height: 72, borderRadius: 12, overflow: 'hidden', backgroundColor: GM.card },
  fill: { width: '100%', height: '100%' },
  backdrop: { flex: 1, backgroundColor: 'rgba(0,0,0,0.9)', alignItems: 'center', justifyContent: 'center' },
  full: { width: '100%', height: '80%' },
});
