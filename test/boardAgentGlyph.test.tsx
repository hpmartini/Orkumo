import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import { AgentGlyph } from '../components/BoardView/BoardCard';
import type { AgentSession } from '../types';

describe('board AgentGlyph', () => {
  it('draws the state icon of /agents with its label', () => {
    render(<AgentGlyph session={{ displayState: 'working' } as unknown as AgentSession} />);
    expect(screen.getByLabelText('Working')).toBeInTheDocument();
  });

  it('shows a dot without a live session', () => {
    render(<AgentGlyph />);
    expect(screen.getByTitle('No running session')).toHaveTextContent('∙');
  });
});
