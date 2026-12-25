import { useRef } from 'react';

export const DEFAULT_TABS = Object.freeze([
  Object.freeze({ id: 'live', label: 'Live' }),
  Object.freeze({ id: 'predict', label: 'Predict' }),
  Object.freeze({ id: 'chat', label: 'Chat' }),
  Object.freeze({ id: 'ai', label: 'AI' }),
]);

/**
 * Controlled single-row tab navigation displayed on mobile/tablet viewports only
 * (`lg:hidden`) so desktop broadcast grids do not duplicate navigation.
 * Supports ArrowLeft, ArrowRight, Home, and End keyboard navigation.
 */
export default function MobileTabs({
  tabs = DEFAULT_TABS,
  activeTab,
  onChange,
}) {
  const buttonRefs = useRef([]);

  function focusAndSelect(index) {
    const nextTab = tabs[index];
    if (!nextTab) {
      return;
    }
    if (typeof onChange === 'function') {
      onChange(nextTab.id);
    }
    const targetButton = buttonRefs.current[index];
    if (targetButton) {
      targetButton.focus();
      targetButton.scrollIntoView({
        block: 'nearest',
        inline: 'nearest',
      });
    }
  }

  function handleKeyDown(event, currentIndex) {
    if (tabs.length === 0) {
      return;
    }
    let nextIndex = null;
    if (event.key === 'ArrowRight') {
      nextIndex = (currentIndex + 1) % tabs.length;
    } else if (event.key === 'ArrowLeft') {
      nextIndex = (currentIndex - 1 + tabs.length) % tabs.length;
    } else if (event.key === 'Home') {
      nextIndex = 0;
    } else if (event.key === 'End') {
      nextIndex = tabs.length - 1;
    }

    if (nextIndex !== null) {
      event.preventDefault();
      focusAndSelect(nextIndex);
    }
  }

  return (
    <nav
      aria-label="Match sections"
      className="border-b border-slate-800 bg-slate-950/95 backdrop-blur-md lg:hidden"
    >
      <div
        role="tablist"
        aria-label="Match view tabs"
        className="mx-auto flex max-w-7xl flex-nowrap items-stretch overflow-x-auto px-2 py-1"
      >
        {tabs.map((tab, index) => {
          const isSelected = tab.id === activeTab;
          return (
            <button
              key={tab.id}
              ref={(el) => {
                buttonRefs.current[index] = el;
              }}
              type="button"
              role="tab"
              id={`tab-${tab.id}`}
              aria-selected={isSelected}
              aria-controls={`panel-${tab.id}`}
              tabIndex={isSelected ? 0 : -1}
              onClick={() => {
                if (typeof onChange === 'function') {
                  onChange(tab.id);
                }
              }}
              onKeyDown={(event) => handleKeyDown(event, index)}
              className={`kb-tab flex min-h-[48px] flex-1 shrink-0 items-center justify-center whitespace-nowrap px-4 py-3 text-sm font-semibold transition-colors focus-visible:outline-offset-[-2px] ${
                isSelected
                  ? 'text-emerald-300'
                  : 'text-slate-400 hover:text-slate-100'
              }`}
            >
              {tab.label}
            </button>
          );
        })}
      </div>
    </nav>
  );
}
