import { findNicknameViolation } from './NicknameModeration';

export const NICKNAME_MAX_LENGTH = 12;
export const NICKNAME_RULE_HINT = '昵称最多12个字符，中文、英文和数字均按1个字符计算';

const CONTROL_OR_INVISIBLE = /[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff]/u;
const ALLOWED = /^[\p{L}\p{N} _·.-]+$/u;
const HAS_LETTER_OR_NUMBER = /[\p{L}\p{N}]/u;

function visibleLength(value: string): number {
    const Segmenter = (Intl as any).Segmenter as
        (new (locale?: string, options?: { granularity: string }) => { segment(input: string): Iterable<unknown> }) | undefined;
    return Segmenter
        ? Array.from(new Segmenter('zh', { granularity: 'grapheme' }).segment(value)).length
        : Array.from(value).length;
}

/** Normalize display names before they reach the server; the server remains authoritative. */
export function parsePlayerNickname(input: string): { nickname: string; error?: string } {
    const normalized = input.normalize('NFKC');
    if (CONTROL_OR_INVISIBLE.test(normalized)) {
        return { nickname: normalized.trim(), error: '昵称不能包含换行、控制字符或隐藏字符' };
    }
    const nickname = normalized.trim().replace(/\s+/gu, ' ');
    if (!nickname) return { nickname, error: '请输入昵称' };
    if (!ALLOWED.test(nickname)) return { nickname, error: '昵称仅支持中文、英文、数字及空格、中点、短横线和下划线' };
    if (!HAS_LETTER_OR_NUMBER.test(nickname)) return { nickname, error: '昵称需包含中文、英文或数字' };
    const violation = findNicknameViolation(nickname);
    if (violation) return { nickname, error: violation };
    if (visibleLength(nickname) > NICKNAME_MAX_LENGTH)
        return { nickname, error: NICKNAME_RULE_HINT };
    return { nickname };
}
