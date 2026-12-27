"""Read normalized Reflex gamepad reports and publish an Xbox-style uinput device."""

import json
import sys

from evdev import AbsInfo, UInput, ecodes


def main():
    stick_axes = (ecodes.ABS_X, ecodes.ABS_Y, ecodes.ABS_RX, ecodes.ABS_RY)
    trigger_axes = (ecodes.ABS_Z, ecodes.ABS_RZ)
    hat_axes = (ecodes.ABS_HAT0X, ecodes.ABS_HAT0Y)
    button_codes = {
        0: ecodes.BTN_SOUTH, 1: ecodes.BTN_EAST, 2: ecodes.BTN_NORTH, 3: ecodes.BTN_WEST,
        4: ecodes.BTN_TL, 5: ecodes.BTN_TR, 8: ecodes.BTN_SELECT, 9: ecodes.BTN_START,
        10: ecodes.BTN_THUMBL, 11: ecodes.BTN_THUMBR, 16: ecodes.BTN_MODE,
    }
    capabilities = {
        ecodes.EV_KEY: list(button_codes.values()),
        ecodes.EV_ABS: [
            *((axis, AbsInfo(0, -32768, 32767, 0, 0, 0)) for axis in stick_axes),
            *((axis, AbsInfo(0, 0, 255, 0, 0, 0)) for axis in trigger_axes),
            *((axis, AbsInfo(0, -1, 1, 0, 0, 0)) for axis in hat_axes),
        ],
    }
    with UInput(capabilities, name="Reflex Xbox 360 Controller",
                vendor=0x045E, product=0x028E, bustype=ecodes.BUS_USB) as device:
        print("GAMEPAD_READY", flush=True)
        for line in sys.stdin:
            report = json.loads(line)
            for axis, value in zip(stick_axes, report["axes"]):
                device.write(ecodes.EV_ABS, axis, max(-32768, min(32767, round(value * 32768))))
            buttons = report["buttons"]
            for axis, index in zip(trigger_axes, (6, 7)):
                device.write(ecodes.EV_ABS, axis, round(buttons[index] * 255))
            for axis, positive, negative in zip(hat_axes, (15, 13), (14, 12)):
                device.write(ecodes.EV_ABS, axis, int(buttons[positive] >= .5) - int(buttons[negative] >= .5))
            for index, code in button_codes.items():
                device.write(ecodes.EV_KEY, code, int(buttons[index] >= .5))
            device.syn()


if __name__ == "__main__":
    main()
