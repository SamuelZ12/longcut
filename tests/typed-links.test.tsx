// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { UrlInput } from '@/components/url-input';
import { extractVideoId } from '@/lib/utils';

afterEach(cleanup);

it.each([
  'https://youtu.be/abcdefghijk', 'youtu.be/abcdefghijk?si=share', 'youtube.com/watch?v=abcdefghijk',
  'www.youtube.com/watch?t=5&v=abcdefghijk', 'https://www.youtube.com/shorts/abcdefghijk?feature=share',
  'm.youtube.com/shorts/abcdefghijk', 'youtube.com/live/abcdefghijk', 'https://www.youtube-nocookie.com/embed/abcdefghijk',
  ' https://music.youtube.com/watch?v=abcdefghijk ', 'https://gaming.youtube.com/watch?v=abcdefghijk', 'kids.youtube.com/watch?v=abcdefghijk',
  'https://www.google.com/url?q=https://www.youtube.com/watch%3Fv%3Dabcdefghijk&sa=D',
  'https://www.google.co.uk/url?sa=t&url=https%3A%2F%2Fyoutu.be%2Fabcdefghijk',
])('opens %s', link => {
  const submit = vi.fn();
  render(<UrlInput onSubmit={submit} mode="smart" onModeChange={() => {}} />);
  const field = screen.getByLabelText<HTMLInputElement>('YouTube URL');
  fireEvent.change(field, { target: { value: link } });
  expect(field.checkValidity()).toBe(true); // The browser blocks the form otherwise.
  fireEvent.submit(field.form!);
  expect(submit).toHaveBeenCalledWith(link, 'abcdefghijk');
});

it.each([
  'https://evil.example/youtube.com/watch?v=abcdefghijk', 'https://evil.example/?next=youtu.be/abcdefghijk',
  'notyoutube.com/watch?v=abcdefghijk', 'youtube.com.evil.example/shorts/abcdefghijk',
  'https://youtube.com@evil.example/shorts/abcdefghijk', 'javascript://youtube.com/shorts/abcdefghijk',
  'https://gaming.youtube.com.evil.example/watch?v=abcdefghijk', 'https://google.com.evil.example/url?q=https://youtu.be/abcdefghijk',
  'https://notgoogle.com/url?q=https://youtu.be/abcdefghijk', 'https://www.google.com/url?q=https://evil.example/youtu.be/abcdefghijk',
  'https://www.google.com/search?q=https://youtu.be/abcdefghijk',
  'https://www.google.com/url?q=https://www.google.com/url?q=https://youtu.be/abcdefghijk',
  'youtube.com/shorts/abcdefghijkl', 'youtube.com/@channel', 'abcdefghijk', '',
])('refuses %s', link => {
  expect(extractVideoId(link)).toBeNull();
});
