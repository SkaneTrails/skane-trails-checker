/**
 * Floating card overlay for map selections.
 *
 * A sibling backdrop consumes outside taps without catching taps inside the card.
 */

import type { ReactNode } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { useTranslation } from '@/lib/i18n';
import { spacing } from '@/lib/theme';

interface FloatingCardOverlayProps {
  isOpen: boolean;
  onClose: () => void;
  children: ReactNode;
}

export const FloatingCardOverlay = ({ isOpen, onClose, children }: FloatingCardOverlayProps) => {
  const { t } = useTranslation();
  if (!isOpen) return null;

  return (
    <View style={styles.container}>
      <Pressable
        style={StyleSheet.absoluteFill}
        onPress={onClose}
        accessibilityLabel={t('common.close')}
      />
      {children}
    </View>
  );
};

const styles = StyleSheet.create({
  container: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    zIndex: 1200,
    justifyContent: 'center',
    alignItems: 'center',
    paddingHorizontal: spacing.xxl,
  },
});
