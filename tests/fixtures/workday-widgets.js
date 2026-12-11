{
  const german = document.documentElement.lang === 'de';
  if (german) {
    for (const element of document.querySelectorAll('[data-de]')) element.textContent = element.dataset.de;
  }

  for (const control of document.querySelectorAll('[data-options]')) {
    const prompt = control.closest('[data-automation-id="multiSelectContainer"]');
    const trigger = prompt?.querySelector('[data-automation-id="promptIcon"]') ?? control;
    let list;
    let timer;
    function close() {
      clearTimeout(timer);
      list?.remove();
      control.setAttribute('aria-expanded', 'false');
    }
    function open(query = '') {
      close();
      control.setAttribute('aria-expanded', 'true');
      timer = setTimeout(() => {
        list = document.createElement('ul');
        list.id = `${control.id}-options`;
        list.setAttribute('role', 'listbox');
        if (!control.hasAttribute('data-unlinked')) control.setAttribute('aria-controls', list.id);
        const values = (german ? control.dataset.optionsDe : control.dataset.options).split('|');
        for (const text of values.filter((name) => name.toLowerCase().includes(query.toLowerCase()))) {
          const option = document.createElement('li');
          option.setAttribute('role', 'option');
          option.textContent = text;
          option.addEventListener('click', () => {
            if (prompt) {
              const item = option.cloneNode(true);
              item.dataset.automationId = 'selectedItem';
              prompt.querySelector('[data-automation-id="selectedItemList"]').replaceChildren(item);
              control.value = '';
            } else {
              control.textContent = text;
            }
            if (control.id === 'country') {
              const city = document.getElementById('city-field');
              city.replaceWith(city.cloneNode(true));
            }
            close();
          });
          list.append(option);
        }
        document.body.append(list);
      }, 20);
    }
    trigger.addEventListener('click', () => control.getAttribute('aria-expanded') === 'true' ? close() : open());
    control.addEventListener('keydown', (event) => {
      if (event.key === 'Escape') close();
      if (event.key === 'Enter' && prompt) {
        event.preventDefault();
        open(control.value);
      }
    });
  }

  const information = document.getElementById('information');
  const questions = document.getElementById('questions');
  information.addEventListener('submit', (event) => {
    event.preventDefault();
    information.hidden = true;
    questions.hidden = false;
  });
  questions.addEventListener('submit', (event) => {
    event.preventDefault();
    questions.dataset.submitted = 'true';
  });

  const firstName = document.getElementById('first');
  let tracked = firstName.value;
  const value = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value');
  Object.defineProperty(firstName, 'value', {
    get: value.get,
    set(next) {
      tracked = next;
      value.set.call(this, next);
    },
  });
  firstName.addEventListener('input', () => {
    if (firstName.value !== tracked) {
      tracked = firstName.value;
      firstName.dataset.reactValue = tracked;
    }
  });
  firstName.addEventListener('change', () => { firstName.dataset.changed = firstName.value; });
  firstName.addEventListener('blur', () => { firstName.dataset.blurred = firstName.value; });
}
