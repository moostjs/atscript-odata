import type { ServiceModel } from "../../edm/model";
import {
  complex,
  complexRef,
  entity,
  entitySet,
  enumeration,
  enumRef,
  nav,
  prop,
  service,
} from "./builders";

/**
 * What the showcase and the metadata fixtures do not hold together, for an emitter that builds
 * types in dependency order: foreign keys declared before the keys they refer to and chained
 * through each other, each with a pattern of its own on top of the ones it takes over; three
 * levels of inheritance with a foreign key to an inherited key; an enumeration of one member;
 * complex types nested in each other and in collections; computed values the service fills in
 * (an enumeration, a member of a complex type that is also a collection's item).
 */
export function edgeCases(): ServiceModel {
  return service({
    version: "v4",
    enumTypes: [
      enumeration("Only", ["One"]),
      enumeration("Color", [
        { name: "Red", label: "Red colour" },
        { name: "Blue", label: "Blue colour" },
      ]),
    ],
    complexTypes: [
      complex("Geo", [prop("Lat", "Double"), prop("Lon", "Double")], { label: "Position" }),
      complex(
        "Place",
        [
          prop("Name", "String", { maxLength: 30 }),
          prop("Stamp", "String", { computed: true, nullable: false }),
          prop("Geo", complexRef("Geo")),
          prop("Colors", enumRef("Color"), { collection: true }),
        ],
        { label: "Place" },
      ),
    ],
    entityTypes: [
      // Booking.Day → Event.Day → Day.Date, the referring type first.
      entity(
        "Booking",
        ["Id"],
        [
          prop("Id", "Guid"),
          prop("Day", "Date"),
          prop("Event", "Guid"),
          prop("Only", enumRef("Only")),
          prop("Shade", enumRef("Color"), { computed: true, nullable: false }),
          prop("Places", complexRef("Place"), { collection: true }),
        ],
        {
          navs: [
            nav("to_Event", "Event", {
              dependent: "local",
              constraints: [
                ["Event", "Id"],
                ["Day", "Day"],
              ],
            }),
          ],
        },
      ),
      entity(
        "Event",
        ["Id", "Day"],
        [
          prop("Id", "Guid"),
          prop("Day", "Date"),
          prop("Start", "TimeOfDay"),
          prop("Color", enumRef("Color"), { label: "Colour" }),
        ],
        {
          navs: [
            nav("to_Day", "Day", { dependent: "local", constraints: [["Day", "Date"]] }),
            nav("to_Bookings", "Booking", {
              collection: true,
              dependent: "target",
              constraints: [
                ["Id", "Event"],
                ["Day", "Day"],
              ],
            }),
          ],
        },
      ),
      entity(
        "Day",
        ["Date"],
        [prop("Date", "Date", { label: "Day" }), prop("Holiday", "Boolean")],
        {
          navs: [
            nav("to_Events", "Event", {
              collection: true,
              dependent: "target",
              constraints: [["Date", "Day"]],
            }),
          ],
        },
      ),
      entity("Base", ["Id"], [prop("Id", "Int64"), prop("Day", "Date")], {
        abstract: true,
        label: "Base",
      }),
      entity("Middle", [], [prop("Place", complexRef("Place"))], {
        baseType: "Base",
        abstract: true,
      }),
      entity("Leaf", [], [prop("Note", "String")], { baseType: "Middle", label: "Leaf" }),
      entity("Twig", ["Id"], [prop("Id", "Int32"), prop("Leaf", "Int64")], {
        navs: [nav("to_Leaf", "Leaf", { dependent: "local", constraints: [["Leaf", "Id"]] })],
      }),
    ],
    sets: [
      entitySet("Bookings", "Booking"),
      entitySet("Events", "Event"),
      entitySet("Days", "Day"),
      entitySet("Leaves", "Leaf"),
      entitySet("Twigs", "Twig"),
    ],
  });
}
