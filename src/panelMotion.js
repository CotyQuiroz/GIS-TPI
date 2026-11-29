/**
 * Gestiona animaciones de entrada y salida suaves (con rebote estilo iOS)
 * para paneles flotantes que usan el atributo `hidden`, evitando cortes bruscos
 * y manejando clics rápidos sin condiciones de carrera.
 */

const panelTimers = new WeakMap();
const panelStates = new WeakMap();

/**
 * Muestra u oculta un elemento reproduciendo sus clases CSS `.is-showing` / `.is-hiding`.
 *
 * @param {HTMLElement | null} el
 * @param {boolean} shouldShow
 * @param {{ durationMs?: number, onHidden?: () => void }} [options]
 */
export function animatePanel(el, shouldShow, options = {}) {
  if (!el) return;
  const durationMs = options.durationMs ?? 480;
  const currentState = panelStates.get(el) ?? !el.hidden;

  if (shouldShow) {
    if (currentState === true && !el.hidden && !el.classList.contains('is-hiding')) {
      return;
    }
    clearTimeout(panelTimers.get(el));
    panelStates.set(el, true);

    el.hidden = false;
    el.classList.remove('is-hiding');
    // Forzar reflow para reiniciar keyframes limpiamente
    void el.offsetWidth;
    el.classList.add('is-showing');

    const timer = setTimeout(() => {
      el.classList.remove('is-showing');
    }, durationMs + 40);
    panelTimers.set(el, timer);
  } else {
    // Si ya está oculto (ej. carga inicial), no animar nada
    if (el.hidden) {
      panelStates.set(el, false);
      el.classList.remove('is-showing', 'is-hiding');
      return;
    }
    if (currentState === false && el.classList.contains('is-hiding')) {
      return;
    }

    clearTimeout(panelTimers.get(el));
    panelStates.set(el, false);

    el.classList.remove('is-showing');
    void el.offsetWidth;
    el.classList.add('is-hiding');

    const timer = setTimeout(() => {
      if (panelStates.get(el) === false) {
        el.classList.remove('is-hiding');
        el.hidden = true;
        if (typeof options.onHidden === 'function') {
          options.onHidden();
        }
      }
    }, durationMs);
    panelTimers.set(el, timer);
  }
}
