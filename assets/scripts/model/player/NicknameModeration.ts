/** Client-side screening only. The server's moderation list and verdict remain authoritative. */
const PROFANITY = [
    '傻逼', '煞笔', '沙比', '操你', '草你', '妈的', '狗娘', '贱人', '去死', '废物', '垃圾',
    'fuck', 'shit', 'bitch', 'asshole',
] as const;

const IMPERSONATION = [
    '官方', '管理员', '客服', '系统', 'gm', 'admin', 'moderator', 'developer',
] as const;

const ADVERTISING = [
    '代充', '出售账号', '收购账号', '加群', '外挂', '脚本', '刷星', '刷币', '微信', 'qq',
] as const;

function fold(value: string): string {
    return value.normalize('NFKC').toLocaleLowerCase()
        .replace(/[^\p{L}\p{N}]+/gu, '')
        .replace(/1/g, 'i').replace(/3/g, 'e').replace(/0/g, 'o')
        .replace(/4/g, 'a').replace(/5/g, 's').replace(/7/g, 't')
        .replace(/(.)\1+/gu, '$1');
}

function isAscii(term: string): boolean {
    return /^[\x00-\x7f]+$/.test(term);
}

function containsAsciiTerm(tokens: readonly string[], foldedTokens: readonly string[], term: string): boolean {
    const direct = tokens.some(token => token === term || (token.startsWith(term) && /^\d+$/.test(token.slice(term.length))));
    const spaced = tokens.filter(token => token.length === 1 && /^[a-z]$/i.test(token)).join('');
    return direct || foldedTokens.includes(term) || spaced.includes(term);
}

function containsTerm(term: string, tokens: readonly string[], foldedTokens: readonly string[], compact: string): boolean {
    return isAscii(term) ? containsAsciiTerm(tokens, foldedTokens, term) : compact.includes(fold(term));
}

export function findNicknameViolation(input: string): string | undefined {
    const normalized = input.normalize('NFKC').toLocaleLowerCase();
    const tokens = normalized.split(/[^\p{L}\p{N}]+/gu).filter(Boolean);
    const foldedTokens = tokens.map(fold);
    const compact = fold(normalized);

    if (/(?:https?:\/\/|www\.|\.(?:com|cn|net|org)(?:\b|$))/iu.test(normalized)
        || ADVERTISING.some(term => containsTerm(term, tokens, foldedTokens, compact))) {
        return '昵称不能包含广告或联系方式';
    }
    if (IMPERSONATION.some(term => containsTerm(term, tokens, foldedTokens, compact))) {
        return '昵称不能冒充官方或管理人员';
    }
    if (PROFANITY.some(term => containsTerm(term, tokens, foldedTokens, compact))) {
        return '昵称包含不适内容，请修改后重试';
    }
    return undefined;
}
