<script lang="ts">
  import { onDestroy } from "svelte";
  import type { HTMLInputAttributes } from "svelte/elements";
  import Icon from "./Icon.svelte";
  import clearIcon from "lucide-static/icons/x.svg?raw";

  interface Props
    extends Omit<HTMLInputAttributes, "value" | "type" | "class" | "oninput" | "onkeydown" | "onblur" | "aria-describedby"> {
    label: string;
    hint: string;
    icon: string;
    describedBy?: string;
    value: string;
    oncommit: (text: string) => void;
    clearable?: boolean;
  }

  let { label, hint, icon, describedBy, value, oncommit, clearable = false, ...attributes }: Props = $props();

  const uid = $props.id();
  let inputId = $derived(attributes.id ?? `${uid}-input`);
  let input: HTMLInputElement;
  let typed: string | undefined;
  let shown = $derived(value);

  function commit() {
    if (typed !== undefined) oncommit(typed);
    typed = undefined;
  }

  function clear() {
    input.value = shown = typed = "";
    commit();
    input.focus();
  }

  onDestroy(commit);
</script>

<div>
  <div class="flex items-center gap-2 text-sm">
    <Icon svg={icon} class="size-5 text-gray-500" />
    <label for={inputId} class="font-medium text-gray-900">{label}</label>
  </div>
  <p id="{uid}-hint" class="mt-0.5 pl-7 text-xs text-gray-500">{hint}</p>
  <div class="relative mt-1.5">
    <input
      bind:this={input}
      type="text"
      class={[
        "block w-full rounded-md bg-white py-1.5 pl-3 text-base text-gray-900 outline-1 -outline-offset-1 outline-gray-300 placeholder:text-gray-400 focus:outline-2 focus:-outline-offset-2 focus:outline-indigo-600 sm:text-sm/6",
        clearable ? "pr-9" : "pr-3",
      ]}
      autocomplete="off"
      autocapitalize="off"
      spellcheck={false}
      enterkeyhint="search"
      {...attributes}
      id={inputId}
      aria-describedby={[`${uid}-hint`, describedBy].filter(Boolean).join(" ")}
      {value}
      oninput={(e) => (shown = typed = e.currentTarget.value)}
      onkeydown={(e) => {
        if (e.key === "Enter") {
          e.preventDefault();
          commit();
          e.currentTarget.blur();
        } else if (e.key === "Escape") {
          typed = undefined;
        }
      }}
      onblur={commit}
    />
    {#if clearable && shown !== ""}
      <button
        type="button"
        class="absolute inset-y-0 right-0 flex w-9 items-center justify-center rounded-md text-gray-400 hover:text-gray-600 focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-600 focus-visible:ring-inset"
        aria-label="Clear {label}"
        title="Clear {label}"
        onmousedown={(e) => e.preventDefault()}
        onclick={clear}
      >
        <Icon svg={clearIcon} class="size-4" />
      </button>
    {/if}
  </div>
</div>
