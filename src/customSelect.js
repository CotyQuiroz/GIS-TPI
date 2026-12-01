/**
 * Reemplaza el menú desplegable nativo del navegador en uno o más <select>
 * por un popover flotante compacto, redondeado y con estética iPhone Clear Glass,
 * manteniendo sincronizado el <select> subyacente (.value, eventos change y MutationObserver).
 */

let activeDropdown = null;

function closeActiveDropdown() {
  if (!activeDropdown) return;
  activeDropdown.close();
  activeDropdown = null;
}

// Cerrar al hacer clic afuera, presionar Esc o redimensionar ventana
document.addEventListener('pointerdown', (event) => {
  if (!activeDropdown) return;
  if (
    activeDropdown.trigger.contains(event.target) ||
    activeDropdown.menu.contains(event.target)
  ) {
    return;
  }
  closeActiveDropdown();
});

document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && activeDropdown) {
    event.stopPropagation();
    const triggerToFocus = activeDropdown.trigger;
    closeActiveDropdown();
    triggerToFocus.focus();
  }
});

window.addEventListener('resize', closeActiveDropdown);

document.addEventListener(
  'scroll',
  (event) => {
    if (!activeDropdown) return;
    if (
      event.target === activeDropdown.menu ||
      (event.target instanceof Node && activeDropdown.menu.contains(event.target))
    ) {
      return;
    }
    closeActiveDropdown();
  },
  true
);

/**
 * Mejora un <select> existente con un dropdown Clear Glass personalizado.
 * @param {HTMLSelectElement | null} selectEl
 * @param {{ maxHeight?: number }} [options]
 */
export function enhanceSelect(selectEl, options = {}) {
  if (!selectEl || selectEl.dataset.enhanced === 'true') return null;
  selectEl.dataset.enhanced = 'true';

  const maxHeight = options.maxHeight || 240;
  const portalRoot = document.getElementById('app') || document.body;

  // Envolver el <select> manteniendo su layout flex original
  const wrapper = document.createElement('div');
  wrapper.className = 'cselect-wrap';
  if (selectEl.classList.contains('query-select')) {
    wrapper.classList.add('cselect-flex');
  } else if (selectEl.classList.contains('scale-select')) {
    wrapper.classList.add('cselect-scale');
  }

  selectEl.parentNode.insertBefore(wrapper, selectEl);
  wrapper.appendChild(selectEl);
  selectEl.classList.add('cselect-native');
  selectEl.tabIndex = -1;
  selectEl.setAttribute('aria-hidden', 'true');

  // Botón disparador Clear Glass
  const trigger = document.createElement('button');
  trigger.type = 'button';
  trigger.className = 'cselect-trigger';
  trigger.setAttribute('aria-haspopup', 'listbox');
  trigger.setAttribute('aria-expanded', 'false');
  if (selectEl.getAttribute('aria-label')) {
    trigger.setAttribute('aria-label', selectEl.getAttribute('aria-label'));
  }

  const labelSpan = document.createElement('span');
  labelSpan.className = 'cselect-value';

  const chevron = document.createElement('span');
  chevron.className = 'cselect-chevron';
  chevron.setAttribute('aria-hidden', 'true');
  chevron.innerHTML = `
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
      <polyline points="6 9 12 15 18 9" />
    </svg>
  `;

  trigger.append(labelSpan, chevron);
  wrapper.appendChild(trigger);

  // Menú flotante montado en #app para nunca quedar recortado por overflow:hidden
  const menu = document.createElement('div');
  menu.className = 'cselect-menu glass-panel';
  menu.setAttribute('role', 'listbox');
  menu.hidden = true;
  menu.style.maxHeight = `${maxHeight}px`;
  portalRoot.appendChild(menu);

  let isOpen = false;

  function syncTriggerLabel() {
    const selectedOption =
      selectEl.options[selectEl.selectedIndex] || selectEl.options[0];
    labelSpan.textContent = selectedOption ? selectedOption.textContent : '';
    trigger.disabled = selectEl.disabled;
  }

  function buildOptionButton(opt, inGroup = false) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = inGroup ? 'cselect-option is-grouped' : 'cselect-option';
    btn.setAttribute('role', 'option');
    btn.dataset.value = opt.value;
    const isSelected = opt.value === selectEl.value;
    btn.classList.toggle('is-selected', isSelected);
    btn.setAttribute('aria-selected', String(isSelected));
    btn.disabled = opt.disabled;

    const text = document.createElement('span');
    text.className = 'cselect-option-text';
    text.textContent = opt.textContent;

    btn.appendChild(text);

    if (isSelected) {
      const check = document.createElement('span');
      check.className = 'cselect-check';
      check.setAttribute('aria-hidden', 'true');
      check.innerHTML = `
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">
          <polyline points="20 6 9 17 4 12" />
        </svg>
      `;
      btn.appendChild(check);
    }

    btn.addEventListener('click', () => {
      const changed = selectEl.value !== opt.value;
      selectEl.value = opt.value;
      syncTriggerLabel();
      close();
      if (changed) {
        selectEl.dispatchEvent(new Event('change', {bubbles: true}));
      }
      trigger.focus();
    });

    return btn;
  }

  function renderMenuItems() {
    menu.innerHTML = '';
    const fragment = document.createDocumentFragment();

    for (const child of Array.from(selectEl.children)) {
      if (child.tagName === 'OPTGROUP') {
        const groupLabel = document.createElement('div');
        groupLabel.className = 'cselect-group-label';
        groupLabel.textContent = child.label;
        fragment.appendChild(groupLabel);

        for (const opt of Array.from(child.children)) {
          if (opt.tagName === 'OPTION') {
            fragment.appendChild(buildOptionButton(opt, true));
          }
        }
      } else if (child.tagName === 'OPTION') {
        fragment.appendChild(buildOptionButton(child));
      }
    }

    menu.appendChild(fragment);
  }

  function positionMenu() {
    const rect = trigger.getBoundingClientRect();
    const viewportH = window.innerHeight;
    const viewportW = window.innerWidth;
    const gap = 6;
    const margin = 14;

    const menuWidth = Math.min(Math.max(rect.width, 180), viewportW - margin * 2);
    let left = rect.left;
    if (left + menuWidth > viewportW - margin) {
      left = Math.max(margin, viewportW - margin - menuWidth);
    }

    const spaceBelow = viewportH - rect.bottom - margin - gap;
    const spaceAbove = rect.top - margin - gap;
    const openUpward = spaceBelow < 160 && spaceAbove > spaceBelow;

    const availableHeight = openUpward
      ? Math.min(maxHeight, Math.max(120, spaceAbove))
      : Math.min(maxHeight, Math.max(120, spaceBelow));

    menu.style.width = `${menuWidth}px`;
    menu.style.left = `${left}px`;
    menu.style.maxHeight = `${availableHeight}px`;

    if (openUpward) {
      menu.style.top = 'auto';
      menu.style.bottom = `${viewportH - rect.top + gap}px`;
      menu.classList.add('is-upward');
    } else {
      menu.style.bottom = 'auto';
      menu.style.top = `${rect.bottom + gap}px`;
      menu.classList.remove('is-upward');
    }
  }

  function open() {
    if (isOpen || selectEl.disabled) return;
    closeActiveDropdown();

    renderMenuItems();
    menu.hidden = false;
    positionMenu();
    // Fuerza reflow para transición suave
    void menu.offsetWidth;
    menu.classList.add('is-open');
    trigger.classList.add('is-open');
    trigger.setAttribute('aria-expanded', 'true');
    isOpen = true;

    const selectedEl = menu.querySelector('.cselect-option.is-selected');
    if (selectedEl) {
      selectedEl.scrollIntoView({block: 'nearest'});
    }

    activeDropdown = controller;
  }

  function close() {
    if (!isOpen) return;
    isOpen = false;
    menu.classList.remove('is-open');
    menu.hidden = true;
    trigger.classList.remove('is-open');
    trigger.setAttribute('aria-expanded', 'false');
    if (activeDropdown === controller) {
      activeDropdown = null;
    }
  }

  trigger.addEventListener('click', (event) => {
    event.stopPropagation();
    if (isOpen) {
      close();
    } else {
      open();
    }
  });

  // Interceptar cambios programáticos en selectEl.value para mantener el texto siempre sincronizado
  const nativeValueDesc = Object.getOwnPropertyDescriptor(
    HTMLSelectElement.prototype,
    'value'
  );
  if (nativeValueDesc && nativeValueDesc.configurable) {
    Object.defineProperty(selectEl, 'value', {
      get() {
        return nativeValueDesc.get.call(this);
      },
      set(val) {
        nativeValueDesc.set.call(this, val);
        syncTriggerLabel();
        if (isOpen) renderMenuItems();
      },
      configurable: true,
    });
  }

  // Escuchar cambios del DOM en <option> / <optgroup> y eventos change / form reset
  const observer = new MutationObserver(() => {
    syncTriggerLabel();
    if (isOpen) {
      renderMenuItems();
      positionMenu();
    }
  });
  observer.observe(selectEl, {childList: true, subtree: true, characterData: true});

  selectEl.addEventListener('change', syncTriggerLabel);
  if (selectEl.form) {
    selectEl.form.addEventListener('reset', () => {
      setTimeout(syncTriggerLabel, 0);
    });
  }

  const controller = {trigger, menu, open, close, sync: syncTriggerLabel};
  syncTriggerLabel();
  return controller;
}

/**
 * Mejora todos los <select> de la app con el menú flotante Clear Glass.
 */
export function setupCustomSelects() {
  enhanceSelect(document.getElementById('query-layer-select'), {maxHeight: 235});
  enhanceSelect(document.getElementById('query-field-select'), {maxHeight: 200});
  enhanceSelect(document.getElementById('editor-categoria'), {maxHeight: 220});
}
