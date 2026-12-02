import { fireEvent, render, screen } from '@testing-library/react';
import { Check } from 'lucide-react';
import { describe, expect, it, vi } from 'vitest';
import { Button } from '../src/components/ui/button.tsx';
import { SizeProvider } from '../src/lib/size-context.tsx';

describe('design kit Button composition', () => {
  it('preserves labels, link semantics, and handlers supplied by the render slot', () => {
    const onClick = vi.fn((event: { preventDefault: () => void }) => event.preventDefault());
    render(
      <Button
        render={
          <a href="/settings" onClick={onClick}>
            Settings
          </a>
        }
      />,
    );
    const link = screen.getByRole('link', { name: 'Settings' });
    fireEvent.click(link);
    expect(onClick).toHaveBeenCalledOnce();
    expect(link).toHaveAttribute('href', '/settings');
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('keeps render functions and disabled controls working', () => {
    const onClick = vi.fn();
    render(
      <Button disabled onClick={onClick} render={(props) => <button {...props} />}>
        Save
      </Button>,
    );
    const button = screen.getByRole('button', { name: 'Save' });
    fireEvent.click(button);
    expect(button).toBeDisabled();
    expect(onClick).not.toHaveBeenCalled();
  });

  it('is a plain button that names its slot and size', () => {
    render(<Button size="compact">Save</Button>);
    const button = screen.getByRole('button', { name: 'Save' });
    expect(button).toHaveAttribute('type', 'button');
    expect(button).toHaveAttribute('data-slot', 'button');
    expect(button).toHaveAttribute('data-size', 'compact');
  });

  it('colours a destructive or warning action on its own variant', () => {
    render(
      <>
        <Button tone="destructive">Delete</Button>
        <Button variant="ghost" tone="destructive">
          Remove
        </Button>
        <Button variant="tertiary" tone="warning">
          Retry
        </Button>
      </>,
    );
    expect(screen.getByRole('button', { name: 'Delete' }).className).toContain(
      '[--foreground:var(--destructive)]',
    );
    expect(screen.getByRole('button', { name: 'Remove' }).className).toContain(
      'hover:text-destructive-foreground',
    );
    expect(screen.getByRole('button', { name: 'Retry' }).className).toContain(
      'text-warning-foreground',
    );
  });

  it('follows the surrounding density, an icon button included', () => {
    render(
      <SizeProvider size="compact">
        <Button>Save</Button>
        <Button size="icon" aria-label="Done">
          <Check />
        </Button>
      </SizeProvider>,
    );
    expect(screen.getByRole('button', { name: 'Save' })).toHaveAttribute('data-size', 'compact');
    expect(screen.getByRole('button', { name: 'Done' })).toHaveAttribute(
      'data-size',
      'icon-compact',
    );
  });

  it('keeps the kit slots: a loading button is disabled, icons and asChild still render', () => {
    render(
      <>
        <Button loading>Connect</Button>
        <Button leadingIcon={Check}>Approve</Button>
        <Button asChild>
          <a href="/library">Library</a>
        </Button>
      </>,
    );
    expect(screen.getByRole('button', { name: 'Connect' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Approve' }).querySelector('svg')).not.toBeNull();
    expect(screen.getByRole('link', { name: 'Library' })).toHaveAttribute('href', '/library');
  });
});
