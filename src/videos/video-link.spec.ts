import { parseVideoLink } from './video-link';

describe('parseVideoLink', () => {
  const ID = 'dQw4w9WgXcQ';

  it.each([
    `https://www.youtube.com/watch?v=${ID}`,
    `https://youtube.com/watch?v=${ID}&t=42s`,
    `https://m.youtube.com/watch?v=${ID}`,
    `https://youtu.be/${ID}?si=abc`,
    `https://www.youtube.com/shorts/${ID}`,
    `https://www.youtube.com/embed/${ID}`,
    `https://www.youtube.com/live/${ID}`,
  ])('normalises YouTube link %s', (url) => {
    expect(parseVideoLink(url)).toEqual({
      provider: 'youtube',
      videoId: ID,
      url: `https://www.youtube.com/watch?v=${ID}`,
      embedUrl: `https://www.youtube.com/embed/${ID}`,
      thumbnailUrl: `https://img.youtube.com/vi/${ID}/hqdefault.jpg`,
    });
  });

  it('rejects a YouTube link with no usable id', () => {
    expect(parseVideoLink('https://www.youtube.com/channel/UC123')).toBeNull();
    expect(parseVideoLink('https://youtu.be/short')).toBeNull();
  });

  it('parses Vimeo', () => {
    const p = parseVideoLink('https://vimeo.com/76979871');
    expect(p).toMatchObject({
      provider: 'vimeo',
      videoId: '76979871',
      embedUrl: 'https://player.vimeo.com/video/76979871',
    });
    expect(parseVideoLink('https://player.vimeo.com/video/76979871')?.url).toBe(
      'https://vimeo.com/76979871',
    );
  });

  it('parses Facebook, TikTok and Instagram', () => {
    expect(
      parseVideoLink('https://www.facebook.com/page/videos/1234567890/'),
    ).toMatchObject({ provider: 'facebook', videoId: '1234567890' });
    expect(
      parseVideoLink('https://www.tiktok.com/@club/video/7234567890123456789'),
    ).toMatchObject({
      provider: 'tiktok',
      videoId: '7234567890123456789',
      embedUrl: 'https://www.tiktok.com/embed/v2/7234567890123456789',
    });
    expect(parseVideoLink('https://vm.tiktok.com/ZMabc/')).toMatchObject({
      provider: 'tiktok',
      embedUrl: null,
    });
    expect(parseVideoLink('https://www.instagram.com/reel/Cabc123/')).toMatchObject({
      provider: 'instagram',
      videoId: 'Cabc123',
      embedUrl: 'https://www.instagram.com/reel/Cabc123/embed',
    });
  });

  it('accepts any other http(s) link as "other"', () => {
    expect(parseVideoLink('https://drive.google.com/file/d/xyz/view')).toMatchObject({
      provider: 'other',
      embedUrl: null,
    });
  });

  it.each([
    'javascript:alert(1)',
    'data:text/html,hi',
    'ftp://example.com/a.mp4',
    'not a url',
    'http://localhost/video',
  ])('rejects %s', (url) => {
    expect(parseVideoLink(url)).toBeNull();
  });
});
