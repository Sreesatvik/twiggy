const paths = {
  menu: 'M3 6h18M3 12h18M3 18h18',
  new: 'M12 4H5a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2h13a2 2 0 0 0 2-2v-7M17 3l4 4-10 10H7v-4z',
  pin: 'M20 10c0 5-8 12-8 12S4 15 4 10a8 8 0 1 1 16 0M15 10a3 3 0 1 1-6 0 3 3 0 1 1 6 0',
  bag: 'M4 8h16l1 13H3zM8 10V6a4 4 0 0 1 8 0v4',
  user: 'M16 7a4 4 0 1 1-8 0 4 4 0 1 1 8 0M4 21a8 7 0 0 1 16 0',
  exit: 'M10 3H4v18h6M9 12h12m-5-5 5 5-5 5',
  send: 'M12 20V4m-7 7 7-7 7 7',
  filters: 'M3 7h4m4 0h10M3 17h10m4 0h4M7 5h4v4H7zM13 15h4v4h-4z',
  close: 'M5 5l14 14M5 19 19 5',
  clock: 'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0M12 7v5l3 2',
  leaf: 'M4 18C-1 4 13 6 21 3c0 14-6 20-17 15Zm-2 3 13-11',
};
export function Icon({ name }: { name: keyof typeof paths }) {
  return (
    <svg
      aria-hidden="true"
      width="21"
      height="21"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d={paths[name]} />
    </svg>
  );
}
