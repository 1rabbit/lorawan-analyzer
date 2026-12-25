// Types of hub-door.cjs, which is a copy of the hub's door/hub-door.js: never edited here
declare function hubDoor(options: { app: string; key: string | undefined }): (ticket: string) => object | null;
export = hubDoor;
