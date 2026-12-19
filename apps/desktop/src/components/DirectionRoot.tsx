import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Direction } from 'radix-ui';
import { languageDir } from '@/i18n';

/**
 * Tells the Radix primitives (menus, selects, tooltips, sliders) the text direction of the current
 * language, so they mirror with the page (`dir` on <html> is set by `setLanguage`). The overlay
 * stays left-to-right: it draws at physical screen coordinates.
 */
export function DirectionRoot({ children, fixed }: { children: ReactNode; fixed?: 'ltr' | 'rtl' }) {
  const { i18n } = useTranslation();
  return <Direction.Provider dir={fixed ?? languageDir(i18n.language)}>{children}</Direction.Provider>;
}
