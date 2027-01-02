import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const engine = vi.hoisted(() => ({
  detectLanguage: vi.fn(),
  readiness: vi.fn(),
  translate: vi.fn(),
}));

vi.mock('../../src/features/content-translation/engine', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/features/content-translation/engine')>();
  return { ...actual, ...engine };
});

import { letterCount, modelLanguage, sameLanguage } from '../../src/features/content-translation/engine';
import { TranslatableText } from '../../src/features/content-translation/TranslatableText';

const BIO = 'こんにちは、私のページへようこそ。毎日写真を投稿しています。';

function renderBio(text = BIO) {
  return render(<TranslatableText text={text}>{(translated) => <p>{translated ?? text}</p>}</TranslatableText>);
}

describe('language tags', () => {
  it('names Chinese by script and maps retired codes as the models do', () => {
    expect(modelLanguage('zh-CN')).toBe('zh-Hans');
    expect(modelLanguage('zh')).toBe('zh-Hans');
    expect(modelLanguage('zh-TW')).toBe('zh-Hant');
    expect(modelLanguage('iw')).toBe('he');
    expect(modelLanguage('no')).toBe('nb');
    expect(modelLanguage('pt-BR')).toBe('pt');
    expect(sameLanguage('en-GB', 'en')).toBe(true);
    expect(sameLanguage('zh-TW', 'zh-CN')).toBe(false);
  });

  it('counts letters in any script, not emoji or digits', () => {
    expect(letterCount('😍🔥 100%')).toBe(0);
    expect(letterCount('写真 abc')).toBe(5);
  });
});

describe('TranslatableText', () => {
  beforeEach(() => {
    localStorage.clear();
    engine.detectLanguage.mockResolvedValue({ language: 'ja', confident: true });
    engine.readiness.mockResolvedValue('ready');
    engine.translate.mockResolvedValue('Hello, welcome to my page. I post photos every day.');
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  it('shows foreign text in the reader’s language and keeps the original a click away', async () => {
    renderBio();

    expect(await screen.findByText('Hello, welcome to my page. I post photos every day.')).toBeInTheDocument();
    expect(screen.getByText('Translated from Japanese')).toBeInTheDocument();
    expect(engine.translate).toHaveBeenCalledWith(BIO, 'ja', 'en');

    fireEvent.click(screen.getByRole('button', { name: 'Show original' }));
    expect(screen.getByText(BIO)).toBeInTheDocument();
    expect(screen.getByText('Original · Japanese')).toBeInTheDocument();
  });

  it('leaves text in the reader’s language, unsure guesses and short text alone', async () => {
    engine.detectLanguage.mockResolvedValueOnce({ language: 'en', confident: true });
    const { unmount } = renderBio('Welcome to my page, I post photos every day.');
    await waitFor(() => expect(engine.detectLanguage).toHaveBeenCalled());
    unmount();

    engine.detectLanguage.mockResolvedValueOnce({ language: 'ja', confident: false });
    renderBio();
    await waitFor(() => expect(engine.detectLanguage).toHaveBeenCalledTimes(2));

    renderBio('hi 😍');
    await act(async () => {});
    expect(engine.detectLanguage).toHaveBeenCalledTimes(2);
    expect(engine.translate).not.toHaveBeenCalled();
    expect(screen.queryByText(/Translated from/)).not.toBeInTheDocument();
  });

  it('asks before Chrome downloads a model', async () => {
    engine.readiness.mockResolvedValue('needs-gesture');
    renderBio();

    const offer = await screen.findByRole('button', { name: 'Translate from Japanese' });
    expect(engine.translate).not.toHaveBeenCalled();
    fireEvent.click(offer);
    expect(await screen.findByText('Translated from Japanese')).toBeInTheDocument();
  });

  it('says so when translating fails and keeps the original', async () => {
    engine.translate.mockRejectedValue(new Error('offline'));
    renderBio();

    expect(await screen.findByText('Couldn’t translate this text'.replace('’', "'"))).toBeInTheDocument();
    expect(screen.getByText(BIO)).toBeInTheDocument();
  });

  it('does nothing when turned off in Appearance', async () => {
    localStorage.setItem('usr_webui_preferences', JSON.stringify({ translateContent: false }));
    renderBio();
    await act(async () => {});
    expect(engine.detectLanguage).not.toHaveBeenCalled();
  });
});
