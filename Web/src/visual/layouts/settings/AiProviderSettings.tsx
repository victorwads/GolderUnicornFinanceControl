import { Button } from "@components/ui/button";
import { Card } from "@components/ui/card";
import { Input } from "@components/ui/input";
import { Label } from "@components/ui/label";
import { RadioGroup, RadioGroupItem } from "@components/ui/radio-group";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@components/ui/select";

interface AiProviderSettingsProps {
  model: AiProviderSettingsViewModel;
}

export default function AiProviderSettings({ model }: AiProviderSettingsProps) {
  const LocalLang = Lang.assistant.provider;
  const options = [
    { id: "openrouter", name: LocalLang.appName, description: LocalLang.appDescription },
    { id: "anthropic", name: LocalLang.anthropicName, description: LocalLang.anthropicDescription },
  ];

  return (
    <div className="space-y-4">
      <RadioGroup value={model.provider} onValueChange={model.onProviderChange} className="space-y-3" aria-label={LocalLang.title}>
        {options.map(({ id, name, description }) => (
          <Card key={id} className="p-3 border-border/50">
            <div className="flex items-start gap-3">
              <RadioGroupItem value={id} id={`ai-provider-${id}`} className="mt-1" />
              <Label htmlFor={`ai-provider-${id}`} className="text-sm cursor-pointer flex-1">
                <div className="font-medium text-foreground mb-1">{name}</div>
                <div className="text-xs text-muted-foreground">{description}</div>
              </Label>
            </div>
          </Card>
        ))}
      </RadioGroup>

      {model.provider === "anthropic" && (
        <div className="space-y-4">
          <p className="rounded-lg border border-primary/30 bg-primary/5 p-3 text-sm text-foreground">{LocalLang.notice}</p>

          <form
            className="space-y-2"
            onSubmit={(event) => {
              event.preventDefault();
              model.onSaveKey();
            }}
          >
            <Label htmlFor="anthropic-key" className="text-sm font-medium">{LocalLang.keyLabel}</Label>
            <Input
              id="anthropic-key"
              type="password"
              autoComplete="off"
              spellCheck={false}
              value={model.keyDraft}
              onChange={(event) => model.onKeyDraftChange(event.target.value)}
              placeholder={model.hasKey ? LocalLang.keyReady : undefined}
              aria-describedby="anthropic-key-help"
            />
            <p id="anthropic-key-help" className="text-xs text-muted-foreground">
              {LocalLang.keyHelp}{" "}
              <a className="underline" href={model.createKeyUrl} target="_blank" rel="noreferrer">{LocalLang.getKey}</a>
            </p>
            <div className="flex flex-wrap gap-2">
              <Button type="submit" disabled={model.busy || !model.keyDraft.trim()}>
                {model.busy ? LocalLang.testing : LocalLang.testAndSave}
              </Button>
              {model.hasKey && (
                <>
                  <Button type="button" variant="outline" disabled={model.busy} onClick={model.onTestKey}>{LocalLang.test}</Button>
                  <Button type="button" variant="outline" disabled={model.busy} onClick={model.onRemoveKey}>{LocalLang.remove}</Button>
                </>
              )}
            </div>
          </form>
        </div>
      )}

      {model.message && (
        <p role="status" className={`text-sm ${model.message.isError ? "text-destructive" : "text-foreground"}`}>{model.message.text}</p>
      )}

      {model.provider === "anthropic" && model.hasKey && (
        <>
          <div className="space-y-2">
            <Label id="anthropic-model-label" className="text-sm font-medium">{LocalLang.modelLabel}</Label>
            <Select value={model.selectedModel} onValueChange={model.onModelChange}>
              <SelectTrigger aria-labelledby="anthropic-model-label">
                <SelectValue placeholder={LocalLang.modelPlaceholder} />
              </SelectTrigger>
              <SelectContent>
                {model.models.map(({ id, name }) => <SelectItem key={id} value={id}>{name}</SelectItem>)}
              </SelectContent>
            </Select>
            <p className="text-xs text-muted-foreground">
              <a className="underline" href={model.pricingUrl} target="_blank" rel="noreferrer">{LocalLang.modelHelp}</a>
            </p>
          </div>

          <div className="space-y-1">
            <p className="text-sm font-medium">{LocalLang.usageTitle}</p>
            {model.usage.length === 0 && <p className="text-sm text-muted-foreground">{LocalLang.usageEmpty}</p>}
            {model.usage.map(({ name, ...amounts }) => (
              <p key={name} className="text-sm text-muted-foreground">
                <span className="text-foreground">{name}</span>: {LocalLang.usage(amounts)}
              </p>
            ))}
            <p className="text-xs text-muted-foreground">{LocalLang.usageHelp}</p>
          </div>
        </>
      )}
    </div>
  );
}

export interface AiProviderSettingsViewModel {
  provider: string;
  onProviderChange: (provider: string) => void;
  hasKey: boolean;
  keyDraft: string;
  onKeyDraftChange: (value: string) => void;
  /** Tests the typed key and saves it only when it works. */
  onSaveKey: () => void;
  onTestKey: () => void;
  onRemoveKey: () => void;
  busy: boolean;
  message: { text: string; isError: boolean } | null;
  models: { id: string; name: string }[];
  selectedModel: string;
  onModelChange: (id: string) => void;
  usage: { name: string; requests: string; input: string; cached: string; output: string }[];
  createKeyUrl: string;
  pricingUrl: string;
}
