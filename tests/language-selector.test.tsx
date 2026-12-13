// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { LanguageSelector } from '@/components/language-selector';

const advance = (ms: number) => act(() => { vi.advanceTimersByTime(ms); });
beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { cleanup(); vi.useRealTimers(); });

function hoverButton() {
  render(<LanguageSelector selectedLanguage={null} activeTab="transcript" onTabSwitch={vi.fn()} />);
  const chevron = screen.getAllByRole('button')[1];
  fireEvent.mouseOver(chevron);
  advance(60);
  return chevron;
}

it('keeps a language search typed immediately after clicking the menu', () => {
  fireEvent.click(hoverButton());
  fireEvent.change(screen.getByPlaceholderText('Search'), { target: { value: 'es' } });
  advance(200);
  expect(screen.queryByDisplayValue('es')).toBeTruthy();
});

it('does not reopen a menu that the user closed before the hover delay', () => {
  const button = hoverButton();
  fireEvent.click(button);
  fireEvent.click(button);
  expect(screen.queryByPlaceholderText('Search')).toBeNull();
  advance(200);
  expect(screen.queryByPlaceholderText('Search')).toBeNull();
});

it('keeps the menu open when moving back to the trigger across the gap', () => {
  const button = hoverButton();
  advance(125);
  const field = screen.getByPlaceholderText('Search');
  fireEvent.mouseOut(field, { relatedTarget: document.body });
  advance(60);
  fireEvent.mouseOver(button);
  advance(100);
  expect(screen.queryByPlaceholderText('Search')).toBe(field);
});

it.each(['en', undefined])('returns from an AI translation to the loaded track (%s) without another request', language => {
  const select = vi.fn();
  render(<LanguageSelector selectedLanguage="es" availableLanguages={language ? [language] : undefined} currentSourceLanguage={language}
    activeTab="transcript" onTabSwitch={vi.fn()} onLanguageChange={select} isAuthenticated />);
  fireEvent.click(screen.getAllByRole('button')[1]);
  fireEvent.click(screen.getByText('Original'));
  expect(select).toHaveBeenCalledWith(null);
});

it('keeps the known source without a track list and asks guests to sign in for English AI', () => {
  const signIn = vi.fn();
  render(<LanguageSelector selectedLanguage={null} currentSourceLanguage="fr"
    activeTab="transcript" onTabSwitch={vi.fn()} onRequestSignIn={signIn} />);
  fireEvent.click(screen.getAllByRole('button')[1]);
  expect.soft(screen.queryByText('French')).toBeTruthy();
  fireEvent.click(screen.getAllByText('English')[0]);
  expect(signIn).toHaveBeenCalledOnce();
});

it.each(['Enter', ' '])('selects a focused language option with %s', key => {
  const select = vi.fn();
  render(<LanguageSelector selectedLanguage={null} currentSourceLanguage="en" activeTab="transcript"
    isAuthenticated onLanguageChange={select} onTabSwitch={vi.fn()} />);
  const trigger = screen.getByRole('button', { name: 'Transcript language' });
  fireEvent.click(trigger);
  expect(trigger.getAttribute('aria-expanded')).toBe('true');
  const choice = screen.getByRole('button', { name: /Español/ });
  choice.focus();
  expect(document.activeElement).toBe(choice);
  fireEvent.keyDown(choice, { key });
  expect(select).toHaveBeenCalledWith('es');
  expect(trigger.getAttribute('aria-expanded')).toBe('false');
});
