import type { Meta, StoryObj } from '@storybook/react-vite';
import { useState } from 'react';
import { expect, userEvent, waitFor, within } from 'storybook/test';
import { Elevated, type PeekingPet, PeekingPets } from './index.ts';

const pets: PeekingPet[] = [
  { id: 'design', name: 'Design', face: 'rabbit', activity: 'rest', chosen: false },
  {
    id: 'build',
    name: 'Build',
    detail: 'Implementation',
    face: 'cat',
    activity: 'working',
    status: 'Answering',
    chosen: false,
  },
  { id: 'review', name: 'Review', face: 'owl', activity: 'sealed', chosen: false },
  {
    id: 'secretary',
    name: 'Secretary',
    face: 'horse',
    activity: 'rest',
    chosen: false,
    apart: true,
  },
];

function Row({ people = pets }: { people?: PeekingPet[] }) {
  const [chosen, setChosen] = useState<string[]>([]);
  return (
    <div className="@container/composer-surface mx-auto w-full max-w-[640px] pt-16">
      <PeekingPets
        label="Choose recipients"
        pets={people.map((pet) => ({ ...pet, chosen: chosen.includes(pet.id) }))}
        onPress={(id) =>
          setChosen((now) => (now.includes(id) ? now.filter((one) => one !== id) : [...now, id]))
        }
        className="px-4"
      />
      <Elevated offset={2} className="relative z-10 h-24 rounded-[var(--shape-panel-radius)]">
        {null}
      </Elevated>
    </div>
  );
}

const meta = { title: 'Components/PeekingPets', component: Row } satisfies Meta<typeof Row>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Meeting: Story = {
  play: async ({ canvasElement }) => {
    const row = within(within(canvasElement).getByRole('toolbar', { name: 'Choose recipients' }));
    const [design, build] = row.getAllByRole('button');
    await userEvent.tab();
    await expect(design).toHaveFocus();
    await userEvent.keyboard('{ArrowRight}');
    await expect(build).toHaveFocus();
    await expect(build).toHaveAccessibleName('Build, Implementation, Answering');
    await userEvent.keyboard('{Enter}');
    await expect(build).toHaveAttribute('aria-pressed', 'true');
    await userEvent.keyboard('{End}');
    await expect(row.getByRole('button', { name: 'Secretary' })).toHaveFocus();
    await userEvent.tab();
    await expect(canvasElement.querySelector('[role="toolbar"] :focus')).toBeNull();
    await waitFor(
      () => {
        for (const element of document.querySelectorAll('[role="tooltip"], [role="tooltip"] *'))
          expect(getComputedStyle(element).opacity).toBe('1');
      },
      { timeout: 10_000 },
    );
  },
};

export const Crowded: Story = {
  args: {
    people: Array.from({ length: 7 }, (_, index) => ({
      ...pets[index % pets.length]!,
      id: `pet-${index}`,
      name: `Participant ${index + 1}`,
      apart: index === 6,
    })),
  },
  decorators: [
    (Story) => (
      <div className="w-[366px]">
        <Story />
      </div>
    ),
  ],
};
