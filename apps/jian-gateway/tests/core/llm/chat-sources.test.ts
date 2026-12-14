import { describe, expect, it } from 'vitest';
import { chatSources } from '../../../src/core/llm/chat-sources.js';

describe('conversation sources', () => {
  it('accepts a GitHub repository name, not an arbitrary URL or tool instruction', () => {
    expect(
      chatSources.safeParse({ kind: 'repositories', repositories: ['octo/example', 'octo/docs'] })
        .success,
    ).toBe(true);
    expect(
      chatSources.safeParse({ kind: 'repositories', repositories: ['https://example.com/a'] })
        .success,
    ).toBe(false);
  });

  it('accepts absolute folder selections on Unix and Windows', () => {
    for (const path of ['/home/octo/project', 'C:\\Users\\Octo\\Project']) {
      expect(chatSources.safeParse({ kind: 'folders', folders: [path] }).success).toBe(true);
    }
    expect(chatSources.safeParse({ kind: 'folders', folders: ['../project'] }).success).toBe(false);
  });
});
