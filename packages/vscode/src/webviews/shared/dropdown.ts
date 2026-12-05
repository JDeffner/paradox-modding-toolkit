import { iconEl } from "./icons";
import { closePopover, isPopoverAnchor, menu, type MenuItem } from "./overlay";

/** A single choice stored on its button, with the shared themed option menu. */
export function dropdown(
  button: HTMLButtonElement,
  items: MenuItem[],
  value?: string
): { setItems(items: MenuItem[], value?: string): void; setValue(value: string): void } {
  button.type = "button";
  button.classList.add("px-btn", "px-dropdown");
  button.dataset.variant = "outline";
  button.dataset.size = "sm";
  button.setAttribute("aria-haspopup", "listbox");
  const label = document.createElement("span");
  label.className = "px-truncate";
  button.replaceChildren(label, iconEl("chevronDown"));
  let choices: MenuItem[] = [];
  let revision = 0;
  const setValue = (next: string): void => {
    button.value = next;
    label.textContent = choices.find((item) => item.value === next)?.label ?? next;
  };
  const setItems = (next: MenuItem[], selected = button.value): void => {
    if (isPopoverAnchor(button)) closePopover();
    revision++;
    choices = [...next];
    setValue(choices.some((item) => item.value === selected) ? selected : (choices[0]?.value ?? ""));
  };
  button.addEventListener("click", () => {
    if (button.disabled) return;
    const openedRevision = revision;
    menu(button, choices, {
      value: button.value,
      onPick: (picked) => {
        if (!button.isConnected || button.disabled || revision !== openedRevision || picked === button.value)
          return;
        setValue(picked);
        button.dispatchEvent(new Event("input", { bubbles: true }));
        button.dispatchEvent(new Event("change", { bubbles: true }));
      },
    });
  });
  setItems(items, value);
  return { setItems, setValue };
}
