import { _decorator, Button, Color, Component, EditBox, isValid, Label, UITransform } from 'cc';
import { GameTables, HERO_TABLE_IDS, HeroRow } from '../../../model/config/GameTables';
import { HeroId } from '../../../model/config/PrototypeConfig';
import { ToastService } from '../../../ui/common/ToastService';

type HeroConfigKey = keyof HeroRow;

interface HeroConfigField {
    key: HeroConfigKey;
    label: string;
    input: string;
}

const HERO_CONFIG_FIELDS: readonly HeroConfigField[] = [
    { key: 'hp', label: '单体生命值', input: 'EditBox1' },
    { key: 'attack', label: '单体攻击力', input: 'EditBox2' },
    { key: 'move_speed_px_s', label: '移速（像素/秒）', input: 'EditBox3' },
    { key: 'attack_rate_s', label: '近战攻速（次/秒）', input: 'EditBox4' },
    { key: 'attack_wait_s', label: '远程攻击后等待（秒）', input: 'EditBox5' },
    { key: 'attack_range_px', label: '攻击范围（像素）', input: 'EditBox6' },
];

const BRIDGE_PORT = 22810;

@_decorator.ccclass('HeroConfigEditor')
export class HeroConfigEditor extends Component {
    private inputs = new Map<HeroConfigKey, EditBox>();
    private listeners: (() => void)[] = [];
    private selected: HeroId = 'swordsman';
    private saving = false;
    private onSaved: () => void = () => {};

    initialize(onSaved: () => void): void {
        this.onSaved = onSaved;
        for (const field of HERO_CONFIG_FIELDS) {
            const input = this.node.getChildByName(field.input)?.getComponent(EditBox);
            if (!input) throw new Error(`HeroConfigEditor: missing ${field.key} input`);
            input.inputMode = EditBox.InputMode.DECIMAL;
            input.returnType = EditBox.KeyboardReturnType.DONE;
            for (const label of [input.textLabel, input.placeholderLabel]) {
                if (!label) continue;
                label.node.getComponent(UITransform)?.setAnchorPoint(0, .5);
                label.verticalAlign = Label.VerticalAlign.CENTER;
                label.horizontalAlign = Label.HorizontalAlign.LEFT;
                label.enableWrapText = false;
            }
            if (input.textLabel) input.textLabel.color = new Color(39, 45, 48, 255);
            if (input.placeholderLabel) input.placeholderLabel.color = new Color(150, 155, 154, 255);
            this.inputs.set(field.key, input);
            const markChanged = (): void => {
                this.setStatus('数值已修改，点击“保存”写入 hero_config.json');
            };
            input.node.on(EditBox.EventType.TEXT_CHANGED, markChanged);
            this.listeners.push(() => {
                if (isValid(input.node, true)) input.node.off(EditBox.EventType.TEXT_CHANGED, markChanged);
            });
        }
        this.bindButton('btn_close', () => this.hide());
        this.bindButton('btn_save', () => { void this.save(); });
        this.node.active = false;
    }

    show(id: HeroId): void {
        this.selected = id;
        this.node.active = true;
        this.node.setSiblingIndex(this.node.parent?.children.length ?? 0);
        // The panel now fills the upper area in the authored prefab; keep the root close control above it.
        this.node.parent?.getChildByName('Close')?.setSiblingIndex(this.node.parent!.children.length - 1);
        this.refresh();
        this.setStatus('可编辑 hero_config.json；保存后会立即刷新当前攻击测试。');
    }

    hide(): void {
        this.node.active = false;
    }

    private refresh(): void {
        const row = GameTables.current.hero(this.selected);
        this.text('nickname', row.name);
        for (const field of HERO_CONFIG_FIELDS) {
            const input = this.inputs.get(field.key);
            if (input) input.string = String(row[field.key] ?? '');
        }
    }

    private async save(): Promise<void> {
        if (this.saving) return;
        let row: HeroRow;
        try {
            row = this.readRow();
            GameTables.validateHeroRow(HERO_TABLE_IDS[this.selected], row);
        } catch (error) {
            this.setStatus(`校验失败：${errorText(error)}`, true);
            return;
        }
        this.saving = true;
        this.setStatus('正在写入 hero_config.json…');
        try {
            await this.writeConfig(HERO_TABLE_IDS[this.selected], row);
            GameTables.setHeroRow(HERO_TABLE_IDS[this.selected], row);
            this.refresh();
            this.setStatus(`保存成功 · ${row.name} 已写入 hero_config.json 并生效`, true);
            this.onSaved();
        } catch (error) {
            this.setStatus(`保存失败：${errorText(error)}`, true);
        } finally {
            this.saving = false;
        }
    }

    private readRow(): HeroRow {
        const row = { ...GameTables.current.hero(this.selected) } as HeroRow;
        for (const field of HERO_CONFIG_FIELDS) {
            const raw = this.inputs.get(field.key)?.string.trim() ?? '';
            const value = Number(raw);
            if (!raw || !Number.isFinite(value)) throw new Error(`${field.label}必须是数字`);
            (row as unknown as Record<string, unknown>)[field.key] = value;
        }
        return row;
    }

    private async writeConfig(id: number, row: HeroRow): Promise<void> {
        if (typeof location === 'undefined' || !/^https?:$/.test(location.protocol))
            throw new Error('当前运行环境不支持写回项目文件，请在编辑器浏览器预览中使用');
        const host = location.hostname === 'localhost' ? 'localhost' : '127.0.0.1';
        let response: Response;
        try {
            response = await fetch(`http://${host}:${BRIDGE_PORT}/hero-config`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ heroId: id, row }),
            });
        } catch {
            throw new Error(`写回服务未启动（端口 ${BRIDGE_PORT}），请重新加载 Cocos 编辑器`);
        }
        if (!response.ok) {
            const message = await response.text().catch(() => '');
            throw new Error(message || `HTTP ${response.status}`);
        }
    }

    private bindButton(path: string, action: () => void): void {
        const node = this.node.getChildByPath(path);
        if (!node) throw new Error(`HeroConfigEditor: missing ${path}`);
        node.on(Button.EventType.CLICK, action);
        this.listeners.push(() => {
            if (isValid(node, true)) node.off(Button.EventType.CLICK, action);
        });
    }

    private text(path: string, value: string): void {
        const label = this.node.getChildByPath(path)?.getComponent(Label);
        if (label) label.string = value;
    }

    private setStatus(value: string, toast = false): void {
        if (toast) ToastService.show(value);
    }

    dispose(): void {
        this.listeners.splice(0).forEach(off => off());
        this.inputs.clear();
    }

    onDestroy(): void { this.dispose(); }
}

function errorText(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
}

