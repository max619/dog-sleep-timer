# Dog Sleep Tracking

Tracks how much a dog sleeps, using sleep periods recorded through a Telegram bot.

## Language

**Caretaker**:
A member of the Household Group, which is what allows them to record Sleeps for the dog. All Caretakers share one record, and any of them can end a Timer another started.
_Avoid_: User, owner, member

**Household Group**:
The one Telegram group where Caretakers and the bot interact.
_Avoid_: Chat, channel

**Sleep**:
One continuous period during which the dog is asleep, with a start and an end. Sleeps never overlap one another.
_Avoid_: Nap, session, record

**Timer**:
A Sleep in progress: its start is known and its end is not yet.
_Avoid_: Active session, running sleep

**Manual Entry**:
A Sleep recorded after it ended, with its times supplied directly rather than captured by a Timer.
_Avoid_: Backfill, log

**Daily Total**:
The amount of sleep that fell within one calendar date in the Household Time Zone. A Sleep that crosses midnight contributes to each date only the portion that occurred on it.
_Avoid_: Daily sleep, day score

**Daily Average**:
The mean Daily Total across the finished dates of the last 7 days, counting only dates since the first recorded Sleep.
_Avoid_: Mean sleep, weekly average

**Dog Handler**:
A professional outside the Household Group who analyses the dog's exported Sleeps.
_Avoid_: Trainer, vet, analyst

**Household Time Zone**:
The single time zone, where the dog lives, used to read every typed time and to define every calendar date.
_Avoid_: Local time, user time zone

**Bark**:
One time the dog barked, recorded with its timestamp and a reason (Trigger, Asks for attention or Other) by tapping Bark on the Status Message and choosing the reason. Barks are counted per calendar date in the Household Time Zone.
_Avoid_: Woof, noise

**Status Message**:
The one current message in the Household Group that shows whether the dog is asleep and offers the next action.
_Avoid_: Dashboard, panel
