export interface NavItem {
  id: string;
  label: string;
}
export interface NavGroup<T extends NavItem = NavItem> {
  title: string;
  items: T[];
}

function normalize(value: string) {
  return value.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLocaleLowerCase("es").trim();
}

/** Search is applied only to the modules already authorized for this session. */
export function filterNavigation<T extends NavItem>(groups: NavGroup<T>[], query: string): NavGroup<T>[] {
  const words = normalize(query).split(/\s+/).filter(Boolean);
  return groups.map(group => ({
    ...group,
    items: group.items.filter(item => {
      const text = normalize(group.title + " " + item.label);
      return words.every(word => text.includes(word));
    }),
  })).filter(group => group.items.length > 0);
}

export function permittedNavigation<T extends NavItem>(
  groups: NavGroup<T>[], allowed: (id: string) => boolean,
): NavGroup<T>[] {
  return groups.map(group => ({ ...group, items: group.items.filter(item => allowed(item.id)) }))
    .filter(group => group.items.length > 0);
}
