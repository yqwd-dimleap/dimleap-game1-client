import { MiniGamePlatform } from './Platform';
export class PlatformTT extends MiniGamePlatform {
    readonly kind = 'tt' as const;

    /** Douyin only returns a non-anonymous code after its login consent flow. */
    override login(): Promise<{ code: string }> { return super.login({ force: true }); }
}
