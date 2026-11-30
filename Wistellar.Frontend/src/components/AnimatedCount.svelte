<script lang="ts">
  import { Tween, prefersReducedMotion } from "svelte/motion";
  import { cubicOut } from "svelte/easing";

  interface Props {
    /** The count to show; until there is one, nothing shows. */
    value: number | undefined;
    format: (count: number) => string;
    /** The number on its way to `value`, as it shows: 0 shows nothing. */
    shown?: number;
    class?: string;
    hidden?: boolean;
    [attribute: `data-${string}`]: string | undefined;
  }

  // No default for `shown`: the parent may bind it to an entry that isn't there yet.
  let { value, format, shown = $bindable(), ...rest }: Props = $props();

  const duration = 600;
  // Counts up or down from where it is to each new value; the first one counts up from 0. With
  // reduced motion it jumps.
  const count = new Tween(0, { duration, easing: cubicOut });

  $effect(() => {
    if (value !== undefined) count.set(value, { duration: prefersReducedMotion.current ? 0 : duration });
  });

  let current = $derived(Math.round(count.current));

  $effect(() => {
    shown = current;
  });
</script>

<span {...rest}>{current ? format(current) : ""}</span>
