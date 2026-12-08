import type { Preview } from '@storybook/react-vite';
import { IntlProvider } from 'use-intl';
import { applyAppearance } from '../../../apps/studio/src/workbench/themes/appearance.ts';
import type { PaletteId } from '../../../apps/studio/src/workbench/themes/palette.ts';
import { DesignKitProvider } from '../src/components/index.ts';
import messages from '../src/messages/en.json' with { type: 'json' };
import korean from '../src/messages/ko.json' with { type: 'json' };
import '../src/fonts.css';
import './preview.css';

const appearance = import.meta.env.VITE_STORY_APPEARANCE as string | undefined;
function showAppearance(name: string) {
  if (name === 'light' || name === 'dark') applyAppearance({ theme: name, palette: null });
  else applyAppearance({ theme: 'light', palette: name as PaletteId });
}

const preview: Preview = {
  parameters: {
    // Accessibility violations fail the story test, not just the panel.
    a11y: { test: 'error' },
    layout: 'padded',
  },
  globalTypes: {
    locale: { description: 'Locale', toolbar: { icon: 'globe', items: ['en', 'ko'] } },
  },
  initialGlobals: { locale: 'en' },
  // Load Inter before a story renders. A swap after the first paint restarts the kit's entrance
  // motion, and the accessibility check would then read colors mid-fade.
  loaders: [
    async () => {
      if (appearance) showAppearance(appearance);
      await document.fonts.load('14px Inter');
      return {};
    },
  ],
  decorators: [
    (Story, context) => (
      <IntlProvider
        locale={context.globals.locale === 'ko' ? 'ko' : 'en'}
        messages={context.globals.locale === 'ko' ? korean : messages}
        timeZone="UTC"
      >
        <DesignKitProvider>
          <Story />
        </DesignKitProvider>
      </IntlProvider>
    ),
  ],
};

export default preview;
