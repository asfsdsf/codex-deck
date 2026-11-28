import type { PluginPaneEntry } from "../../web/plugin-host/contributions";
import PaneMore from "../../web/plugins/pane-more";
import { PluginIcon } from "../../web/plugins/plugin-icon";
import { RightPaneIcon } from "../../web/components/deepseek/right-pane-icons";

export default function RightPaneGuide({
  entries,
  onOpen,
  onBrowse,
  onCreate,
}: {
  entries: readonly PluginPaneEntry[];
  onOpen: (key: string) => void;
  onBrowse: () => void;
  onCreate?: () => void;
}) {
  return (
    <div className="right-pane-start">
      <div className="right-pane-start__entries">
        <RightPaneIcon
          name="hero"
          className="right-pane-start__compass"
          size={56}
        />
        {entries.map(({ key, title, description, icon }) => (
          <button
            key={key}
            type="button"
            onClick={() => onOpen(key)}
            className="right-pane-start__entry"
            data-right-pane-guide-entry={key}
          >
            <span
              className={`right-pane-start__icon right-pane-start__icon--${key}`}
            >
              <PluginIcon icon={icon} size={22} />
            </span>
            <span className="right-pane-start__entry-copy">
              <span className="right-pane-start__entry-title">{title}</span>
              {description && (
                <span className="right-pane-start__entry-description">
                  {description}
                </span>
              )}
            </span>
          </button>
        ))}
        <PaneMore side="right" onBrowse={onBrowse} onCreate={onCreate} />
      </div>
    </div>
  );
}
