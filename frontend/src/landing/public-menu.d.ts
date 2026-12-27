declare module 'virtual:public-menu' {
  export const restaurants: Array<{
    id: string;
    name: string;
    city: string;
    cuisine: string;
    lat: number;
    lng: number;
    rating: number;
  }>;
  export const dishes: Array<{
    id: string;
    restaurant_id: string;
    name: string;
    veg_type: string;
    jain_friendly: boolean;
    allergens: string[];
    price: number;
    prep_minutes: number;
  }>;
}

declare module 'virtual:restaurants' {
  export { restaurants } from 'virtual:public-menu';
}
